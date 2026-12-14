#requires -Version 5.1
<#
  Installation d'Opera Eye :
   1. cree le dossier de donnees et un jeton aleatoire
   2. ecrit extension/config.js avec ce jeton
   3. installe un raccourci de demarrage automatique (dossier Startup)
   4. demarre le pont maintenant et verifie qu'il repond
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$DataDir = Join-Path $env:LOCALAPPDATA 'opera-eye'
$TokenFile = Join-Path $DataDir 'token.txt'

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

if (-not (Test-Path $TokenFile) -or [string]::IsNullOrWhiteSpace((Get-Content $TokenFile -Raw))) {
    $bytes = [byte[]]::new(32)
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($bytes)
    $rng.Dispose()
    $token = -join ($bytes | ForEach-Object { $_.ToString('x2') })
    Set-Content -Path $TokenFile -Value $token -Encoding ASCII -NoNewline
}

$token = (Get-Content $TokenFile -Raw).Trim()

# Profil de remplissage : modele vide cree au premier lancement.
$profileFile = Join-Path $DataDir 'profile.json'
if (-not (Test-Path $profileFile)) {
    $template = [ordered]@{
        version   = 1
        identity  = [ordered]@{ firstName = ''; lastName = ''; fullName = ''; birthDate = ''; sex = ''; citizenship = '' }
        contact   = [ordered]@{ email = ''; phone = ''; preferredLanguage = 'Français (fr-CA)' }
        address   = [ordered]@{ street = ''; city = ''; province = ''; provinceCode = ''; postalCode = ''; country = 'Canada' }
        education = @()
        employment = @()
        preferences = [ordered]@{ language = 'fr-CA' }
        answers   = [ordered]@{ presentation = ''; motivation = ''; experience = ''; availability = ''; strengths = '' }
        facts     = @()
        doNotAutofill = @('mot de passe', 'numéro de carte de crédit', 'CVV / CVC', 'NAS / numéro d''assurance sociale', 'CAPTCHA')
    }
    $template | ConvertTo-Json -Depth 10 | Set-Content -Path $profileFile -Encoding UTF8
}

$config = @"
// Genere par install.ps1 - ne pas versionner.
self.OPERA_EYE_CONFIG = {
  token: '$token',
  endpoint: 'http://127.0.0.1:8787'
};
"@
Set-Content -Path (Join-Path $Root 'extension\config.js') -Value $config -Encoding UTF8

# Cle Gemini : fichier local cree depuis le modele s'il n'existe pas encore
# (la cle elle-meme se saisit dans le popup et n'est jamais versionnee).
$geminiConfig = Join-Path $Root 'extension\gemini-config.js'
$geminiExample = Join-Path $Root 'extension\gemini-config.example.js'
if (-not (Test-Path $geminiConfig) -and (Test-Path $geminiExample)) {
    Copy-Item -Path $geminiExample -Destination $geminiConfig
}

# Raccourci de demarrage automatique
$startup = [Environment]::GetFolderPath('Startup')
$lnkPath = Join-Path $startup 'Opera Eye Bridge.lnk'
$wsh = New-Object -ComObject WScript.Shell
$lnk = $wsh.CreateShortcut($lnkPath)
$lnk.TargetPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
$lnk.Arguments = '"' + (Join-Path $Root 'start-bridge.vbs') + '"'
$lnk.WorkingDirectory = $Root
$lnk.WindowStyle = 7
$lnk.Description = 'Pont local Opera Eye (lecture + remplissage sur demande)'
$lnk.Save()

# Demarrage immediat si le port est libre
$listening = $false
try { $listening = (Test-NetConnection -ComputerName 127.0.0.1 -Port 8787 -InformationLevel Quiet -WarningAction SilentlyContinue) } catch { }
if (-not $listening) {
    Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\wscript.exe') `
        -ArgumentList ('"' + (Join-Path $Root 'start-bridge.vbs') + '"')
    Start-Sleep -Seconds 2
}

$health = $null
try {
    $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/health' -TimeoutSec 5 -ErrorAction Stop
} catch {
    Write-Warning "Le pont ne repond pas encore: $($_.Exception.Message)"
}

Write-Host ''
Write-Host 'Opera Eye - installation terminee' -ForegroundColor Green
Write-Host ("  Dossier      : {0}" -f $Root)
Write-Host ("  Donnees      : {0}" -f $DataDir)
Write-Host ("  Jeton        : {0}...{1}" -f $token.Substring(0, 8), $token.Substring($token.Length - 8))
Write-Host ("  Auto-demarrage: {0}" -f $lnkPath)
if ($health) { Write-Host ("  Pont         : actif (port {0}, v{1})" -f $health.port, $health.version) -ForegroundColor Green }
else { Write-Host '  Pont         : inactif (lance start-bridge.vbs)' -ForegroundColor Yellow }
Write-Host ''
Write-Host 'Etape suivante : opera://extensions > mode developpeur > Charger l''extension non empaquetee >' -ForegroundColor Cyan
Write-Host ("                 {0}" -f (Join-Path $Root 'extension'))
Write-Host ''
