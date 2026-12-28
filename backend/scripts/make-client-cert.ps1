# AFTA Item 18 - working mTLS prototype: generate a test CA and a client certificate.
# The client certificate CN is the username. For production, certificates must be
# issued by the organization/national CA instead of this test CA.
#
# Example:
#   powershell -ExecutionPolicy Bypass -File backend/scripts/make-client-cert.ps1 -Username afta_admin

param(
  [Parameter(Mandatory = $true)][string]$Username,
  [string]$OutDir = "",
  [string]$OpenSsl = "C:\Program Files\Git\usr\bin\openssl.exe"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $OpenSsl)) {
  throw "openssl not found at: $OpenSsl (pass -OpenSsl <path> to override)"
}

if (-not $OutDir) {
  $OutDir = Join-Path (Split-Path -Parent $PSCommandPath) "..\certs"
}
$OutDir = (Resolve-Path $OutDir).Path
$caKey = Join-Path $OutDir "afta-ca.key"
$caCrt = Join-Path $OutDir "afta-ca.crt"
$clientsDir = Join-Path $OutDir "clients"
New-Item -ItemType Directory -Force -Path $clientsDir | Out-Null

# 1) Test CA (only if missing)
if (-not (Test-Path $caCrt)) {
  Write-Output "Creating test CA..."
  & $OpenSsl req -x509 -newkey rsa:2048 -nodes -keyout $caKey -out $caCrt -days 3650 -subj "/CN=Negaran AFTA Test CA/O=Negaran System/C=IR"
  Write-Output "CA created: $caCrt"
} else {
  Write-Output "CA already exists: $caCrt"
}

# 2) Client key + CSR
$key = Join-Path $clientsDir "$Username.key"
$csr = Join-Path $clientsDir "$Username.csr"
$crt = Join-Path $clientsDir "$Username.crt"

& $OpenSsl req -newkey rsa:2048 -nodes -keyout $key -out $csr -subj "/CN=$Username/O=Negaran Client/C=IR"

# 3) Sign with the CA and add clientAuth extensions
$extFile = Join-Path $env:TEMP "afta-client-ext-$Username.cnf"
"basicConstraints = CA:FALSE`nkeyUsage = digitalSignature, keyEncipherment`nextendedKeyUsage = clientAuth" | Set-Content -Encoding ascii -Path $extFile

& $OpenSsl x509 -req -in $csr -CA $caCrt -CAkey $caKey -CAcreateserial -out $crt -days 825 -extfile $extFile

Remove-Item $csr -Force -ErrorAction SilentlyContinue
Remove-Item $extFile -Force -ErrorAction SilentlyContinue

$fp = (& $OpenSsl x509 -in $crt -noout -fingerprint -sha256) -replace "SHA256 Fingerprint=", ""
Write-Output ""
Write-Output "Client certificate created:"
Write-Output "  CRT    : $crt"
Write-Output "  KEY    : $key"
Write-Output "  CN     : $Username"
Write-Output "  SHA256 : $fp"
