# تست رمزنگاری TLS/HTTPS محصول (مطابق اسکن افتا: پروتکل‌ها، ECDHE و Forward Secrecy)
# اجرا:  powershell -ExecutionPolicy Bypass -File .\test-tls.ps1
# اگر روی همان سرور محصول اجرا می‌کنی، بنویس:  -Server localhost

param(
  [string]$Server = "192.168.35.118",
  [int]$Port = 8000
)

$ErrorActionPreference = "Stop"

# در PowerShell 5.1 نام الگوریتم تبادل کلید به‌صورت کد عددی SChannel برمی‌گردد؛ این تابع آن را خوانا می‌کند.
function Get-KeyExchangeName([string]$kex) {
  switch ($kex) {
    "44550" { "ECDHE (CALG_ECDH_EPHEM)" }
    "44551" { "ECDHE (CALG_ECDH_EPHEM)" }
    "43525" { "ECDH static (CALG_ECDH)" }
    "43522" { "DHE (CALG_DH_EPHEM)" }
    "41984" { "RSA key exchange" }
    "9216"  { "RSA sign" }
    "None"  { "n/a" }
    default { $kex }
  }
}

function Invoke-TlsProbe {
  param(
    [string]$Target,
    [int]$TargetPort,
    [System.Security.Authentication.SslProtocols]$Protocols
  )
  $tcp = New-Object System.Net.Sockets.TcpClient
  try {
    $tcp.Connect($Target, $TargetPort)
    $cb = [System.Net.Security.RemoteCertificateValidationCallback] { param($s, $c, $ch, $e) $true }
    $ssl = New-Object System.Net.Security.SslStream($tcp.GetStream(), $false, $cb)
    $ssl.AuthenticateAsClient($Target, $null, $Protocols, $false)

    $info = [ordered]@{
      Protocol    = [string]$ssl.SslProtocol
      Cipher      = [string]$ssl.CipherAlgorithm
      CipherBits  = $ssl.CipherStrength
      Hash        = [string]$ssl.HashAlgorithm
      KeyExchange = [string]$ssl.KeyExchangeAlgorithm
    }
    if ($ssl.PSObject.Properties.Name -contains 'NegotiatedCipherSuite') {
      $info['Suite'] = [string]$ssl.NegotiatedCipherSuite
    }
    $info['KeyExchangeName'] = Get-KeyExchangeName $info.KeyExchange
    $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($ssl.RemoteCertificate)
    $info['CertKeyType'] = $cert.PublicKey.Oid.FriendlyName
    $info['CertSubject'] = $cert.Subject
    $info['CertIssuer']  = $cert.Issuer

    $ssl.Dispose()
    return [pscustomobject]$info
  } catch {
    return [pscustomobject]@{ Error = $_.Exception.Message }
  } finally {
    $tcp.Close()
  }
}

Write-Host ("=== TLS probe: {0}:{1} ===" -f $Server, $Port) -ForegroundColor Cyan

$best = Invoke-TlsProbe $Server $Port ([System.Security.Authentication.SslProtocols]::None)
if ($best.Error) {
  Write-Host "FAILED: no TLS handshake -> $($best.Error)" -ForegroundColor Red
  Write-Host "The server is probably still on plain HTTP. Enable TLS and restart it." -ForegroundColor Yellow
  return
}

Write-Host "Negotiated protocol : $($best.Protocol)"
Write-Host "Cipher / bits       : $($best.Cipher) / $($best.CipherBits)"
Write-Host "Key exchange        : $($best.KeyExchangeName)"
if ($best.Suite) { Write-Host "Cipher suite        : $($best.Suite)" }
Write-Host "Certificate key     : $($best.CertKeyType)"
Write-Host "Certificate subject : $($best.CertSubject)"

$isTls13   = ("$($best.Protocol)" -match '13')
$isEcdheKex = ("$($best.KeyExchangeName)" -match 'ECDHE') -or ("$($best.Suite)" -match 'ECDHE') -or ("$($best.Cipher)" -match 'ECDH')
if ($isTls13 -or $isEcdheKex) {
  if ($isTls13 -and -not $isEcdheKex) {
    Write-Host "RESULT: TLS 1.3 with AEAD (always uses ephemeral key exchange = Forward Secrecy) = OK" -ForegroundColor Green
  } else {
    Write-Host "RESULT: elliptic-curve key exchange (ECDHE / Forward Secrecy) = OK" -ForegroundColor Green
  }
} else {
  Write-Host "RESULT: no elliptic-curve key exchange detected (check cipher config)" -ForegroundColor Yellow
}

if ($best.CertKeyType -match 'ECC') {
  Write-Host "RESULT: server certificate uses an elliptic-curve key (ECDSA) = OK" -ForegroundColor Green
} else {
  Write-Host "NOTE: server certificate key is $($best.CertKeyType) (ECDSA is preferred for this requirement)" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "--- per-protocol checks ---" -ForegroundColor Cyan

$t12 = Invoke-TlsProbe $Server $Port ([System.Security.Authentication.SslProtocols]::Tls12)
if (-not $t12.Error) { Write-Host ("TLS 1.2 : OK  ({0} / {1})" -f $t12.Cipher, $t12.KeyExchangeName) -ForegroundColor Green }
else { Write-Host ("TLS 1.2 : FAILED -> {0}" -f $t12.Error) -ForegroundColor Red }

foreach ($name in @('Tls', 'Tls11')) {
  $r = Invoke-TlsProbe $Server $Port ([System.Security.Authentication.SslProtocols]::$name)
  if ($r.Error) { Write-Host ("$name : rejected (correct)") -ForegroundColor Green }
  else { Write-Host ("$name : ACCEPTED (must be rejected!)") -ForegroundColor Red }
}

Write-Host ""
Write-Host "Done." -ForegroundColor Cyan
