$ErrorActionPreference = "Stop"

$tailwindVersion = "3.4.17"
$compilerPath = Join-Path $env:TEMP "tailwindcss-v$tailwindVersion-windows-x64.exe"
$compilerUrl = "https://github.com/tailwindlabs/tailwindcss/releases/download/v$tailwindVersion/tailwindcss-windows-x64.exe"
$expectedSha256 = "67F1C5E3F5A03406A7BF5BADF5ADA09B79F3AE78EC43450C15F7E983068DA346"

if (-not (Test-Path -LiteralPath $compilerPath)) {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -Uri $compilerUrl -OutFile $compilerPath
}

$actualSha256 = (Get-FileHash -LiteralPath $compilerPath -Algorithm SHA256).Hash
if ($actualSha256 -ne $expectedSha256) {
  throw "Tailwind CLI SHA-256 mismatch. Check the downloaded file."
}

$offlineJsonPath = Join-Path -Path $PSScriptRoot -ChildPath '..'
$offlineJsonDirectory = (Resolve-Path -LiteralPath $offlineJsonPath).Path
Push-Location $offlineJsonDirectory
try {
  & $compilerPath -c tailwind.config.js -i styles/input.css -o assets/css/tailwind.css --minify
  if ($LASTEXITCODE -ne 0) {
    throw "Tailwind CSS build failed with exit code $LASTEXITCODE."
  }
} finally {
  Pop-Location
}

Write-Output "Generated assets/css/tailwind.css."
