<#
  ساخت گواهی خودامضا (Self-Signed) برای اجرای محصول روی HTTPS در شبکهٔ آزمایشگاهی افتا.

  نمونهٔ اجرا (PowerShell):
    powershell -ExecutionPolicy Bypass -File .\scripts\make-dev-cert.ps1 -IpAddress 192.168.35.118

  خروجی: فایل backend/certs/server.pfx  (رمز پیش‌فرض: changeit)

  سپس بک‌اند را با این متغیرها اجرا کنید:
    set HTTPS_PFX_FILE=<مسیر کامل server.pfx>
    set HTTPS_PFX_PASSPHRASE=changeit
    npm run dev
#>
param(
  [string]$IpAddress = "",
  [string]$DnsName   = $env:COMPUTERNAME,
  [string]$OutDir    = (Join-Path $PSScriptRoot "..\certs"),
  [string]$Password  = "changeit",
  [ValidateSet("ECDSA_P256","ECDSA_P384","ECDSA_P521")]
  [string]$KeyAlgorithm = "ECDSA_P384",
  [int]$Years        = 2
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir | Out-Null }

# فهرست نام‌ها و IPهای معتبر (SAN)
$san = "DNS=$DnsName&DNS=localhost&IPAddress=127.0.0.1"
if ($IpAddress) { $san = "$san&IPAddress=$IpAddress" }

Write-Host "در حال ساخت گواهی خودامضا برای: $san"

$cert = New-SelfSignedCertificate `
  -Subject "CN=$DnsName" `
  -TextExtension @("2.5.29.17={text}$san") `
  -KeyAlgorithm $KeyAlgorithm `
  -KeyExportPolicy Exportable `
  -CertStoreLocation "Cert:\CurrentUser\My" `
  -NotAfter (Get-Date).AddYears($Years) `
  -FriendlyName "PublicFinance-Dev-Cert"

$pwd = ConvertTo-SecureString -String $Password -Force -AsPlainText
$pfxPath = Join-Path $OutDir "server.pfx"
Export-PfxCertificate -Cert $cert -FilePath $pfxPath -Password $pwd | Out-Null

Write-Host ""
Write-Host "✅ گواهی ساخته شد: $pfxPath"
Write-Host ""
Write-Host "برای اجرای بک‌اند روی HTTPS این متغیرها را تنظیم کنید:"
Write-Host ('  $env:HTTPS_PFX_FILE = "' + $pfxPath + '"')
Write-Host ('  $env:HTTPS_PFX_PASSPHRASE = "' + $Password + '"')
Write-Host "  npm run dev"
