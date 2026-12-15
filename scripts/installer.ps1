# Installation de l'outil sur un poste Windows, sans droits d'administrateur (lance par installer.cmd).
#   1. Node.js : celui du systeme s'il est present (version 20 ou plus), sinon un Node.js PORTABLE
#      (zip officiel de nodejs.org) range dans .outils\node, dans le dossier de l'outil.
#   2. npm ci : les dependances de l'outil, exactement celles de package-lock.json.
#   3. Chromium de Playwright : necessaire a l'axe D (analyse dynamique).
# Rien n'est ecrit hors de ce dossier, sauf Chromium (%LOCALAPPDATA%\ms-playwright) et le cache de npm.
# Relancer le script est sans danger : ce qui est deja en place n'est pas retelecharge.
# Le fichier reste en ASCII : il est lu par installer.cmd sans passer par la politique d'execution des scripts.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# Node.js portable : version ET empreinte SHA-256 epinglees. L'empreinte vient du fichier SHASUMS256.txt publie
# par nodejs.org pour cette version (https://nodejs.org/dist/<version>/SHASUMS256.txt, ligne du zip win-x64).
# Changer de version = changer les deux, et relire l'empreinte a cet endroit.
# Windows sur ARM : l'emulation x64 de Windows 11 fait tourner ce Node.js x64 ; Playwright y telecharge alors le Chromium x64.
$NodeVersion = 'v24.24.0'
$NodeSha256 = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
$NodeZip = "node-$NodeVersion-win-x64.zip"
$NodeUrl = "https://nodejs.org/dist/$NodeVersion/$NodeZip"
$NodeMajeurMinimum = 20

function Dire($texte) { Write-Host $texte }

# Lance un programme natif et leve une erreur s'il ne se termine pas par le code 0.
function Lancer($programme, [string[]]$arguments) {
  & $programme @arguments
  if ($LASTEXITCODE -ne 0) { throw "La commande a echoue (code $LASTEXITCODE) : $programme $($arguments -join ' ')" }
}

# SHA-256 par .NET : Get-FileHash n'existe que dans un module que Windows PowerShell ne retrouve pas toujours (voir installer.cmd).
function Empreinte-Sha256($chemin) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $flux = [System.IO.File]::OpenRead($chemin)
  try { return ([System.BitConverter]::ToString($sha.ComputeHash($flux)) -replace '-', '').ToLowerInvariant() } finally { $flux.Dispose(); $sha.Dispose() }
}

function Version-De($exe) {
  try { return ((& $exe --version) | Select-Object -First 1).ToString().Trim() } catch { return $null }
}

$etape = 'preparation'
try {
  $racine = $env:GWAUDIT_RACINE
  if (-not $racine -or -not (Test-Path -LiteralPath (Join-Path $racine 'package.json'))) {
    throw "Dossier de l'outil introuvable (package.json absent) : lancer installer.cmd depuis le dossier de l'outil."
  }
  $racine = (Resolve-Path -LiteralPath $racine).Path.TrimEnd('\')
  Set-Location -LiteralPath $racine
  # Le Node.js portable contient des chemins de plus de 110 caracteres : un dossier d'outil trop profond depasserait les 260 de Windows.
  if ($racine.Length -gt 120) { throw "Le dossier de l'outil a un chemin trop long ($($racine.Length) caracteres) : le deplacer plus pres de la racine du disque (par exemple D:\gwaudit) et relancer." }

  $dossierOutils = Join-Path $racine '.outils'
  $dossierNode = Join-Path $dossierOutils 'node'
  $nodeLocal = Join-Path $dossierNode 'node.exe'
  $node = $null

  # --- 1. Node.js ---
  $etape = 'Node.js'
  if (Test-Path -LiteralPath $nodeLocal) {
    $v = Version-De $nodeLocal
    if ($v -eq $NodeVersion) {
      $node = $nodeLocal
      Dire "Node.js portable deja present ($v)."
    } else {
      Dire "Node.js portable ancien ou illisible ($v) : remplace par $NodeVersion."
      Remove-Item -LiteralPath $dossierNode -Recurse -Force
    }
  }
  if (-not $node -and $env:GWAUDIT_NODE_PORTABLE -ne '1') {
    $systeme = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($systeme) {
      $v = Version-De $systeme.Source
      if ($v -match '^v(\d+)\.' -and [int]$Matches[1] -ge $NodeMajeurMinimum) {
        $node = $systeme.Source
        Dire "Node.js du systeme utilise ($v) : rien a telecharger."
      } else {
        Dire "Node.js du systeme trop ancien ou illisible ($v ; version $NodeMajeurMinimum ou plus necessaire) : un Node.js portable est installe a la place."
      }
    }
  }
  if (-not $node) {
    New-Item -ItemType Directory -Force -Path $dossierOutils | Out-Null
    $zip = Join-Path $dossierOutils $NodeZip
    if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
    Dire "Telechargement de Node.js $NodeVersion (environ 38 Mo) depuis nodejs.org ..."
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    # Derriere un proxy d'entreprise : le proxy du systeme, avec la session Windows de l'utilisateur.
    try { $proxy = [Net.WebRequest]::DefaultWebProxy; if ($proxy) { $proxy.Credentials = [Net.CredentialCache]::DefaultNetworkCredentials } } catch { }
    Invoke-WebRequest -UseBasicParsing -Uri $NodeUrl -OutFile $zip
    $empreinte = Empreinte-Sha256 $zip
    if ($empreinte -ne $NodeSha256) {
      Remove-Item -LiteralPath $zip -Force
      throw "Empreinte SHA-256 du fichier telecharge differente de celle attendue (recue $empreinte, attendue $NodeSha256) : fichier refuse et supprime."
    }
    Dire 'Empreinte SHA-256 verifiee. Extraction ...'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $extrait = Join-Path $dossierOutils "node-$NodeVersion-win-x64"
    if (Test-Path -LiteralPath $extrait) { Remove-Item -LiteralPath $extrait -Recurse -Force }
    [System.IO.Compression.ZipFile]::ExtractToDirectory($zip, $dossierOutils)
    if (Test-Path -LiteralPath $dossierNode) { Remove-Item -LiteralPath $dossierNode -Recurse -Force }
    Move-Item -LiteralPath $extrait -Destination $dossierNode
    Remove-Item -LiteralPath $zip -Force
    $v = Version-De $nodeLocal
    if ($v -ne $NodeVersion) { throw "Le Node.js portable ne se lance pas (version lue : $v). Une regle de securite du poste bloque peut-etre les programmes lances depuis ce dossier." }
    $node = $nodeLocal
    Dire "Node.js portable installe : $dossierNode ($v)."
  }

  # Les programmes lances par npm (et npm lui-meme) retrouvent ce Node.js par le PATH de ce processus.
  $dossierDuNode = Split-Path -Parent $node
  $env:PATH = "$dossierDuNode;$env:PATH"

  # --- 2. Dependances ---
  # node + npm-cli.js plutot que npm.cmd / npm.ps1 : pas de shell, pas de politique d'execution des scripts.
  $etape = 'dependances (npm ci)'
  Dire ''
  Dire "Installation des dependances (npm ci) ..."
  $npmCli = Join-Path $dossierDuNode 'node_modules\npm\bin\npm-cli.js'
  if (Test-Path -LiteralPath $npmCli) {
    Lancer $node @($npmCli, 'ci', '--no-audit', '--no-fund')
  } else {
    Lancer 'npm.cmd' @('ci', '--no-audit', '--no-fund')
  }

  # --- 3. Chromium ---
  $etape = 'Chromium (axe D)'
  Dire ''
  Dire 'Telechargement de Chromium pour l''axe D (150 a 300 Mo, plusieurs minutes) ...'
  $cliPlaywright = Join-Path $racine 'node_modules\playwright\cli.js'
  if (-not (Test-Path -LiteralPath $cliPlaywright)) { throw "Playwright n'est pas installe dans node_modules (dependance facultative ignoree par npm ?)." }
  Lancer $node @($cliPlaywright, 'install', 'chromium')

  # --- Bilan ---
  Dire ''
  if (-not (Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue)) {
    Dire 'ATTENTION : git est introuvable sur ce poste. L''audit d''un lien GitHub (le seul mode de l''interface) en a besoin ; l''audit d''un dossier local, en ligne de commande, non.'
    Dire ''
  }
  Dire 'Installation terminee. Pour utiliser l''outil : double-cliquer sur lancer-interface.cmd.'
  exit 0
} catch {
  Dire ''
  Dire "ERREUR pendant l'etape '$etape' : $($_.Exception.Message)"
  if ($etape -like 'Chromium*') {
    Dire "Les dependances sont installees : l'outil fonctionne sans l'axe D. Relancer installer.cmd pour reessayer Chromium quand le reseau le permet."
  } else {
    Dire "Relancer installer.cmd une fois la cause corrigee : ce qui est deja en place n'est pas retelecharge."
  }
  exit 1
}
