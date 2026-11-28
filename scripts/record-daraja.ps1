# Asks for your Daraja sandbox credentials (not echoed, not saved) and runs the recorder.
# Paste each value when prompted. Optional values can be left empty by pressing Enter.
# Pass -CallbackUrl <public url> to skip that prompt (for example the address an ngrok tunnel to port 8787 prints).
param([string]$CallbackUrl)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)

function Read-Secret([string]$prompt) {
  $secure = Read-Host -AsSecureString $prompt
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

$env:DARAJA_CONSUMER_KEY = Read-Secret 'Consumer key'
$env:DARAJA_CONSUMER_SECRET = Read-Secret 'Consumer secret'
$env:DARAJA_PASSKEY = Read-Secret 'STK Push passkey (Test Credentials page)'
$env:DARAJA_PHONE = '254708374149'

$callback = $CallbackUrl
if (-not $callback) { $callback = Read-Host 'Public callback URL from your tunnel (optional, press Enter to skip)' }
if ($callback) { $env:CALLBACK_URL = $callback }

$credential = Read-Secret 'Security credential for B2C, status, reversal and balance (optional, press Enter to skip)'
if ($credential) {
  $env:DARAJA_SECURITY_CREDENTIAL = $credential
  $initiator = Read-Host 'Initiator Name from the Test Credentials page (press Enter for testapi)'
  $env:DARAJA_INITIATOR = $(if ($initiator) { $initiator } else { 'testapi' })
  $business = Read-Host 'Shortcode 1 from the Test Credentials page (press Enter to use 600992)'
  if ($business) { $env:DARAJA_B2C_SHORTCODE = $business }
}

npm run contract:record -- daraja
