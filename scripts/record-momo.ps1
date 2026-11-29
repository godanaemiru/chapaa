# Asks for your MTN MoMo sandbox subscription keys (not echoed, not saved) and runs the recorder.
# Pass -CallbackUrl <public url> (for example the address an ngrok tunnel to port 8787 prints): the MoMo sandbox only
# calls back to a hostname registered with the API user, so the host of that URL is registered automatically.
param([string]$CallbackUrl)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)

function Read-Secret([string]$prompt) {
  $secure = Read-Host -AsSecureString $prompt
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

if (-not $CallbackUrl) { $CallbackUrl = Read-Host 'Public callback URL from your tunnel (needed for MoMo callbacks)' }
$env:CALLBACK_URL = $CallbackUrl
$env:MOMO_CALLBACK_HOST = ([Uri]$CallbackUrl).Host

$env:MOMO_COLLECTION_KEY = Read-Secret 'Collection primary key'

$disbursement = Read-Secret 'Disbursement primary key (optional, press Enter to skip)'
if ($disbursement) { $env:MOMO_DISBURSEMENT_KEY = $disbursement }

$payers = Read-Host 'Payer phone numbers, comma separated (press Enter for 46733123450)'
if ($payers) { $env:MOMO_PAYERS = $payers }

npm run contract:record -- momo
