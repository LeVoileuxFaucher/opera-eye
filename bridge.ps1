#requires -Version 5.1
<#
  Opera Eye Bridge - pont local en lecture seule.
  Ecoute uniquement sur 127.0.0.1. Toutes les routes (sauf /health et /) exigent le jeton.
  Routes:
    GET  /health   -> etat du pont (sans contenu de page)
    GET  /page     -> dernier instantane complet (jeton requis)
    POST /push     -> reception d'un instantane (jeton requis)
    GET  /         -> page de statut minimale
#>
[CmdletBinding()]
param(
    [int]$Port = 8787,
    [switch]$Rotate
)

$ErrorActionPreference = 'Stop'
$Version = '1.1.0'
$StartedAt = Get-Date

$DataDir   = Join-Path $env:LOCALAPPDATA 'opera-eye'
$TokenFile = Join-Path $DataDir 'token.txt'
$PageFile  = Join-Path $DataDir 'latest.json'
$LogFile   = Join-Path $DataDir 'bridge.log'
$ProfileFile = Join-Path $DataDir 'profile.json'
$JobsDir   = Join-Path $DataDir 'jobs'
$AssistModelFile = Join-Path $DataDir 'assist-model.txt'
$MaxBody   = 8MB
$MaxPdf    = 64MB
$MaxShot   = 16MB

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
New-Item -ItemType Directory -Force -Path $JobsDir | Out-Null

function New-Token {
    $bytes = [byte[]]::new(32)
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($bytes)
    $rng.Dispose()
    return (-join ($bytes | ForEach-Object { $_.ToString('x2') }))
}

if ($Rotate -or -not (Test-Path $TokenFile)) {
    New-Token | Set-Content -Path $TokenFile -Encoding ASCII -NoNewline
}

$Token = (Get-Content -Path $TokenFile -Raw).Trim()
if ([string]::IsNullOrWhiteSpace($Token)) { throw "Jeton vide: $TokenFile" }

# Restreindre l'acces aux fichiers de donnees a l'utilisateur courant.
try {
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
        "$env:USERDOMAIN\$env:USERNAME", 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
    Set-Acl -Path $DataDir -AclObject $acl
} catch {
    # non bloquant : le dossier est deja sous le profil utilisateur
}

if (Test-Path $LogFile) {
    $size = (Get-Item $LogFile).Length
    if ($size -gt 1MB) { Move-Item -Force $LogFile "$LogFile.old" }
}

function Write-Log([string]$Message) {
    try {
        $line = '{0} {1}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $Message
        Add-Content -Path $LogFile -Value $line -Encoding UTF8
    } catch { }
}

function Send-Bytes($Context, [int]$Code, [string]$ContentType, [byte[]]$Bytes) {
    $res = $Context.Response
    $res.StatusCode = $Code
    $res.ContentType = $ContentType
    $res.Headers['Cache-Control'] = 'no-store'
    $res.Headers['X-Content-Type-Options'] = 'nosniff'
    $res.ContentLength64 = $Bytes.Length
    if ($Bytes.Length -gt 0) { $res.OutputStream.Write($Bytes, 0, $Bytes.Length) }
}

function Send-Json($Context, [int]$Code, $Object) {
    $json = if ($Object -is [string]) { $Object } else { $Object | ConvertTo-Json -Depth 40 -Compress }
    if ([string]::IsNullOrWhiteSpace($json)) { $json = '{}' }
    Send-Bytes $Context $Code 'application/json; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes($json))
}

function Send-Text($Context, [int]$Code, [string]$Text) {
    Send-Bytes $Context $Code 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes($Text))
}

function Add-Cors($Context) {
    $origin = $Context.Request.Headers['Origin']
    if ($origin -and $origin -match '^chrome-extension://') {
        $Context.Response.Headers['Access-Control-Allow-Origin'] = $origin
        $Context.Response.Headers['Vary'] = 'Origin'
    }
    $Context.Response.Headers['Access-Control-Allow-Headers'] = 'content-type, x-token'
    $Context.Response.Headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS'
    $Context.Response.Headers['Access-Control-Max-Age'] = '600'
}

function Get-ProvidedToken($Request) {
    $t = $Request.Headers['X-Token']
    if (-not $t) { $t = $Request.QueryString['token'] }
    if ($null -eq $t) { return $null }
    return $t.Trim()
}

function Test-Auth($Context) {
    $provided = Get-ProvidedToken $Context.Request
    if ([string]::IsNullOrWhiteSpace($provided)) { return $false }
    if ($provided.Length -ne $Token.Length) { return $false }
    $same = $true
    for ($i = 0; $i -lt $Token.Length; $i++) {
        if ($provided[$i] -ne $Token[$i]) { $same = $false }
    }
    return $same
}

function Read-RawBody($Request, [long]$Limit) {
    $ms = New-Object System.IO.MemoryStream
    $buffer = [byte[]]::new(65536)
    $total = 0
    while ($true) {
        $read = $Request.InputStream.Read($buffer, 0, $buffer.Length)
        if ($read -le 0) { break }
        $total += $read
        if ($total -gt $Limit) { throw 'Payload too large' }
        $ms.Write($buffer, 0, $read)
    }
    return $ms.ToArray()
}

function Read-Body($Request) {
    return [System.Text.Encoding]::UTF8.GetString((Read-RawBody $Request $MaxBody))
}

# ---------------------------------------------------------------------------
# Assistance de formulaire (mode assist)
# ---------------------------------------------------------------------------

function Save-JsonFile([string]$Path, $Object) {
    $json = $Object | ConvertTo-Json -Depth 30
    $tmp = "$Path.tmp"
    [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
    Move-Item -Force $tmp $Path
}

function Read-JsonFile([string]$Path) {
    if (-not (Test-Path $Path)) { return $null }
    try { return ([System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8) | ConvertFrom-Json) }
    catch { return $null }
}

function Get-OperaCli {
    $candidates = @()
    $cliRoot = Join-Path $env:APPDATA 'ai.opencode.desktop\cli'
    if (Test-Path $cliRoot) {
        $dirs = Get-ChildItem -Path $cliRoot -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending
        foreach ($d in $dirs) { $candidates += (Join-Path $d.FullName 'opencode-cli.exe') }
    }
    $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\ai.opencode.desktop\resources\opencode-cli.exe')
    foreach ($c in $candidates) { if (Test-Path $c) { return $c } }
    return $null
}

function Get-AllowedTargets($Job) {
    $set = @{}
    foreach ($f in @($Job.schema.fields)) { if ($f -and $f.id) { $set[[string]$f.id] = $true } }
    foreach ($c in @($Job.schema.choices)) {
        if ($c -and $c.id) { $set[[string]$c.id] = $true }
        foreach ($o in @($c.options)) { if ($o -and $o.id) { $set[[string]$o.id] = $true } }
    }
    return $set
}

function Extract-JsonPlan([string]$Text) {
    if ([string]::IsNullOrWhiteSpace($Text)) { return $null }
    $t = $Text.Trim()
    $t = [regex]::Replace($t, '(?s)^```[a-zA-Z]*\s*', '')
    $t = [regex]::Replace($t, '(?s)\s*```$', '')
    $start = $t.IndexOf('{')
    $end = $t.LastIndexOf('}')
    if ($start -lt 0 -or $end -le $start) { return $null }
    $json = $t.Substring($start, $end - $start + 1)
    try { return ($json | ConvertFrom-Json) } catch { return $null }
}

function Start-AssistJob([string]$JobDir, $Job) {
    $cli = Get-OperaCli
    if (-not $cli) { throw 'opencode-cli introuvable' }

    $jobFile = Join-Path $JobDir 'job.json'
    $outFile = Join-Path $JobDir 'out.jsonl'
    $errFile = Join-Path $JobDir 'err.txt'
    Save-JsonFile $jobFile $Job

    $prompt = "Traite le job joint. Reponds uniquement avec l'objet JSON d'actions, sans texte autour ni bloc de code."
    $argList = @('run', '--agent', 'opera-assist', '--archived', '--format', 'json', '--file', $jobFile, $prompt)
    if (Test-Path $AssistModelFile) {
        $model = (Get-Content -Path $AssistModelFile -Raw).Trim()
        if ($model) { $argList = @('run', '--agent', 'opera-assist', '--model', $model, '--archived', '--format', 'json', '--file', $jobFile, $prompt) }
    }

    $quoted = ($argList | ForEach-Object {
        if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ }
    }) -join ' '

    $p = Start-Process -FilePath $cli -ArgumentList $quoted `
        -RedirectStandardOutput $outFile -RedirectStandardError $errFile `
        -WindowStyle Hidden -PassThru
    return $p.Id
}

function Get-AssistResult([string]$JobId) {
    if ($JobId -notmatch '^[a-f0-9]{8,32}$') { return $null }
    $dir = Join-Path $JobsDir $JobId
    if (-not (Test-Path $dir)) { return $null }
    $metaFile = Join-Path $dir 'meta.json'
    $meta = Read-JsonFile $metaFile
    if (-not $meta) { return $null }
    if ($meta.state -ne 'pending') { return $meta }

    $alive = $false
    try { $alive = [bool](Get-Process -Id ([int]$meta.pid) -ErrorAction SilentlyContinue) } catch { $alive = $false }
    if ($alive) {
        $age = 0.0
        try { $age = ((Get-Date) - [datetime]$meta.startedAt).TotalSeconds } catch { $age = 0.0 }
        if ($age -lt 120) { return $meta }
        try { Stop-Process -Id ([int]$meta.pid) -Force -ErrorAction SilentlyContinue } catch { }
        $meta.state = 'error'
        $meta.error = 'delai depasse (120 s)'
        $meta | Add-Member -NotePropertyName finishedAt -NotePropertyValue ((Get-Date).ToString('o')) -Force
        Save-JsonFile $metaFile $meta
        return $meta
    }

    # Processus termine : lire la sortie JSONL de l'agent.
    Start-Sleep -Milliseconds 250
    $text = ''
    $errText = ''
    $retryMs = $null
    $outFile = Join-Path $dir 'out.jsonl'
    if (Test-Path $outFile) {
        try {
            foreach ($line in [System.IO.File]::ReadLines($outFile)) {
                if ([string]::IsNullOrWhiteSpace($line)) { continue }
                $o = $null
                try { $o = $line | ConvertFrom-Json } catch { continue }
                if ($o.type -eq 'error') {
                    $msg = $null
                    try { $msg = $o.error.message } catch { }
                    if (-not $msg) { try { $msg = $o.error.data.message } catch { } }
                    if ($msg) { $errText = [string]$msg } else { $errText = ($o.error | ConvertTo-Json -Depth 8 -Compress) }
                    try { if ($o.error.retryAfterMs) { $retryMs = [long]$o.error.retryAfterMs } } catch { }
                } elseif ($o.type -eq 'text' -and $o.part -and $o.part.text) {
                    $text += [string]$o.part.text
                }
            }
        } catch { $errText = $_.Exception.Message }
    }
    $errFile = Join-Path $dir 'err.txt'
    if (-not $errText -and (Test-Path $errFile)) {
        try { $errText = (Get-Content -Path $errFile -Raw).Trim() } catch { }
    }

    $job = Read-JsonFile (Join-Path $dir 'job.json')
    $allowed = Get-AllowedTargets $job
    $plan = Extract-JsonPlan $text

    $result = [ordered]@{ state = 'error'; jobId = $JobId }
    if ($plan -and $plan.actions) {
        $allowedTypes = @('setValue', 'setContentEditable', 'selectOption', 'setChecked', 'choose')
        $actions = @()
        $rejected = 0
        foreach ($a in @($plan.actions)) {
            if ($actions.Count -ge 100) { break }
            if (-not $a) { continue }
            $type = [string]$a.type
            $target = [string]$a.target
            if ($allowedTypes -notcontains $type) { $rejected++; continue }
            if (-not $allowed.ContainsKey($target)) { $rejected++; continue }
            $actions += $a
        }
        $result = [ordered]@{
            state      = 'done'
            jobId      = $JobId
            actions    = $actions
            notes      = [string]$plan.notes
            rejected   = $rejected
            finishedAt = (Get-Date).ToString('o')
        }
    } else {
        $msg = 'aucun JSON valide dans la reponse de l agent'
        if ($errText) { $msg = $errText }
        elseif ($text) { $msg = $text.Substring(0, [Math]::Min(500, $text.Length)) }
        $result = [ordered]@{
            state        = 'error'
            jobId        = $JobId
            error        = $msg
            retryAfterMs = $retryMs
            finishedAt   = (Get-Date).ToString('o')
        }
    }

    Save-JsonFile $metaFile $result
    Write-Log ("assist {0}: {1} action(s)" -f $JobId, @($result.actions).Count)
    return $result
}

$listener = New-Object System.Net.HttpListener
$prefix = "http://127.0.0.1:$Port/"
$listener.Prefixes.Add($prefix)
$listener.Start()
Write-Log "Pont demarre sur $prefix (v$Version)"

$statusPage = @'
<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>Opera Eye Bridge</title>
<style>body{font-family:Segoe UI,sans-serif;background:#1c1b22;color:#e7e7ee;padding:32px}
code{background:#2b2a33;padding:2px 6px;border-radius:4px}</style></head>
<body><h1>Opera Eye Bridge</h1>
<p>Pont local : lecture de page et assistance de formulaire.</p>
<p>Routes : <code>/health</code>, <code>/page</code> (jeton), <code>POST /push</code> (jeton),
<code>/profile</code> (jeton), <code>POST /assist</code> et <code>GET /assist</code> (jeton).</p>
<p>L'assistance ne soumet jamais un formulaire et ne navigue jamais : elle ne fait que remplir des champs.</p>
<p>Le jeton se trouve dans <code>%LOCALAPPDATA%\opera-eye\token.txt</code>.</p>
</body></html>
'@

try {
    while ($listener.IsListening) {
        $context = $null
        try {
            $context = $listener.GetContext()
        } catch {
            break
        }

        $req = $context.Request
        $path = $req.Url.AbsolutePath.TrimEnd('/')
        if ([string]::IsNullOrEmpty($path)) { $path = '/' }
        $method = $req.HttpMethod

        try {
            Add-Cors $context

            if ($method -eq 'OPTIONS') {
                $context.Response.StatusCode = 204
                $context.Response.Headers['Content-Length'] = '0'
                continue
            }

            switch -Regex ("$method $path") {
                '^GET /health$' {
                    $lastAt = $null
                    if (Test-Path $PageFile) { $lastAt = (Get-Item $PageFile).LastWriteTime.ToString('o') }
                    Send-Json $context 200 ([ordered]@{
                        ok             = $true
                        service        = 'opera-eye-bridge'
                        version        = $Version
                        port           = $Port
                        startedAt      = $StartedAt.ToString('o')
                        uptimeSeconds  = [int]((Get-Date) - $StartedAt).TotalSeconds
                        lastPushFileAt = $lastAt
                    })
                }

                '^GET /$' {
                    Send-Bytes $context 200 'text/html; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes($statusPage))
                }

                '^GET /page$' {
                    if (-not (Test-Auth $context)) { Send-Json $context 401 '{"ok":false,"error":"unauthorized"}'; break }
                    if (-not (Test-Path $PageFile)) { Send-Json $context 404 '{"ok":false,"error":"no page captured yet"}'; break }
                    $raw = [System.IO.File]::ReadAllText($PageFile, [System.Text.Encoding]::UTF8)
                    if ([string]::IsNullOrWhiteSpace($raw)) { Send-Json $context 404 '{"ok":false,"error":"empty"}'; break }
                    Send-Bytes $context 200 'application/json; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes($raw))
                }

                '^POST /push$' {
                    if (-not (Test-Auth $context)) { Send-Json $context 401 '{"ok":false,"error":"unauthorized"}'; break }
                    $origin = $req.Headers['Origin']
                    if ($origin -and $origin -notmatch '^chrome-extension://') {
                        Send-Json $context 403 '{"ok":false,"error":"bad origin"}'; break
                    }
                    $body = Read-Body $req
                    if ([string]::IsNullOrWhiteSpace($body)) { Send-Json $context 400 '{"ok":false,"error":"empty body"}'; break }
                    try {
                        $obj = $body | ConvertFrom-Json
                    } catch {
                        Send-Json $context 400 '{"ok":false,"error":"invalid json"}'; break
                    }
                    $obj | Add-Member -NotePropertyName receivedAt -NotePropertyValue ((Get-Date).ToString('o')) -Force
                    $tmp = "$PageFile.tmp"
                    $jsonOut = $obj | ConvertTo-Json -Depth 40
                    [System.IO.File]::WriteAllText($tmp, $jsonOut, (New-Object System.Text.UTF8Encoding($false)))
                    Move-Item -Force $tmp $PageFile
                    $host_ = $null
                    try { $host_ = ([Uri]$obj.url).Host } catch { $host_ = $obj.url }
                    Write-Log ("push reçu: {0} ({1} chars texte)" -f $host_, $obj.textLength)
                    Send-Json $context 200 '{"ok":true}'
                }

                '^GET /profile$' {
                    if (-not (Test-Auth $context)) { Send-Json $context 401 '{"ok":false,"error":"unauthorized"}'; break }
                    if (-not (Test-Path $ProfileFile)) { Send-Json $context 404 '{"ok":false,"error":"no profile"}'; break }
                    $raw = [System.IO.File]::ReadAllText($ProfileFile, [System.Text.Encoding]::UTF8)
                    Send-Bytes $context 200 'application/json; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes($raw))
                }

                '^POST /profile$' {
                    if (-not (Test-Auth $context)) { Send-Json $context 401 '{"ok":false,"error":"unauthorized"}'; break }
                    $origin = $req.Headers['Origin']
                    if ($origin -and $origin -notmatch '^chrome-extension://') {
                        Send-Json $context 403 '{"ok":false,"error":"bad origin"}'; break
                    }
                    $body = Read-Body $req
                    try { $obj = $body | ConvertFrom-Json } catch { Send-Json $context 400 '{"ok":false,"error":"invalid json"}'; break }
                    Save-JsonFile $ProfileFile $obj
                    Write-Log 'profil mis a jour'
                    Send-Json $context 200 '{"ok":true}'
                }

                '^POST /assist$' {
                    if (-not (Test-Auth $context)) { Send-Json $context 401 '{"ok":false,"error":"unauthorized"}'; break }
                    $origin = $req.Headers['Origin']
                    if ($origin -and $origin -notmatch '^chrome-extension://') {
                        Send-Json $context 403 '{"ok":false,"error":"bad origin"}'; break
                    }
                    $body = Read-Body $req
                    try { $obj = $body | ConvertFrom-Json } catch { Send-Json $context 400 '{"ok":false,"error":"invalid json"}'; break }
                    $fieldCount = @($obj.schema.fields).Count
                    $choiceCount = @($obj.schema.choices).Count
                    if (($fieldCount + $choiceCount) -eq 0) { Send-Json $context 400 '{"ok":false,"error":"nothing to fill"}'; break }
                    if (($fieldCount + $choiceCount) -gt 300) { Send-Json $context 413 '{"ok":false,"error":"too many fields"}'; break }

                    $jobId = [guid]::NewGuid().ToString('N').Substring(0, 12)
                    $dir = Join-Path $JobsDir $jobId
                    New-Item -ItemType Directory -Force -Path $dir | Out-Null
                    try {
                        $procId = Start-AssistJob $dir $obj
                    } catch {
                        Send-Json $context 500 ('{"ok":false,"error":"' + ($_.Exception.Message -replace '"', '') + '"}')
                        break
                    }
                    Save-JsonFile (Join-Path $dir 'meta.json') ([ordered]@{
                        state       = 'pending'
                        jobId       = $jobId
                        pid         = $procId
                        startedAt   = (Get-Date).ToString('o')
                        url         = [string]$obj.url
                        instruction = [string]$obj.instruction
                    })
                    Write-Log ("assist {0} demarre ({1} champ(s), {2} choix)" -f $jobId, $fieldCount, $choiceCount)
                    Send-Json $context 200 ([ordered]@{ ok = $true; id = $jobId })
                }

                '^GET /assist$' {
                    if (-not (Test-Auth $context)) { Send-Json $context 401 '{"ok":false,"error":"unauthorized"}'; break }
                    $id = [string]$req.QueryString['id']
                    $res = Get-AssistResult $id
                    if (-not $res) { Send-Json $context 404 '{"ok":false,"error":"unknown job"}'; break }
                    Send-Json $context 200 $res
                }

                '^POST /pdf$' {
                    if (-not (Test-Auth $context)) { Send-Json $context 401 '{"ok":false,"error":"unauthorized"}'; break }
                    try { $bytes = Read-RawBody $req $MaxPdf } catch { Send-Json $context 413 '{"ok":false,"error":"pdf too large"}'; break }
                    if ($null -eq $bytes -or $bytes.Length -eq 0) { Send-Json $context 400 '{"ok":false,"error":"empty pdf"}'; break }
                    $dest = Join-Path $DataDir 'latest.pdf'
                    $tmp = "$dest.tmp"
                    [System.IO.File]::WriteAllBytes($tmp, $bytes)
                    Move-Item -Force $tmp $dest
                    Write-Log ("pdf recu: {0} octets" -f $bytes.Length)
                    Send-Json $context 200 ([ordered]@{ ok = $true; path = $dest; bytes = $bytes.Length })
                }

                '^POST /shot$' {
                    if (-not (Test-Auth $context)) { Send-Json $context 401 '{"ok":false,"error":"unauthorized"}'; break }
                    try { $bytes = Read-RawBody $req $MaxShot } catch { Send-Json $context 413 '{"ok":false,"error":"screenshot too large"}'; break }
                    if ($null -eq $bytes -or $bytes.Length -eq 0) { Send-Json $context 400 '{"ok":false,"error":"empty screenshot"}'; break }
                    $dest = Join-Path $DataDir 'latest.png'
                    $tmp = "$dest.tmp"
                    [System.IO.File]::WriteAllBytes($tmp, $bytes)
                    Move-Item -Force $tmp $dest
                    Write-Log ("capture recue: {0} octets" -f $bytes.Length)
                    Send-Json $context 200 ([ordered]@{ ok = $true; path = $dest; bytes = $bytes.Length })
                }

                default {
                    Send-Json $context 404 '{"ok":false,"error":"not found"}'
                }
            }
        } catch {
            try { Send-Json $context 500 ('{"ok":false,"error":"' + ($_.Exception.Message -replace '"','') + '"}') } catch { }
            Write-Log ("erreur: " + $_.Exception.Message)
        } finally {
            try { $context.Response.OutputStream.Close() } catch { }
            try { $context.Response.Close() } catch { }
        }
    }
} finally {
    try { $listener.Stop(); $listener.Close() } catch { }
    Write-Log 'Pont arrete'
}
