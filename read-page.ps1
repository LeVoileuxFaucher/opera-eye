#requires -Version 5.1
# Wrapper local : relaie vers le script du skill opera-eye.
$skill = Join-Path $env:USERPROFILE '.config\opencode\skills\opera-eye\scripts\read-opera.ps1'
if (-not (Test-Path $skill)) { throw "Skill opera-eye introuvable : $skill" }
& $skill @args
