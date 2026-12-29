<#
.SYNOPSIS
    Downloads the quiz results from the Google Apps Script endpoint and saves them
    as a UTF-8 (BOM) CSV file plus a JSON backup on this computer.

.DESCRIPTION
    Reads SHEETS_ENDPOINT and SHEETS_TOKEN from assets\config.js automatically.
    Run it from the project folder:

        powershell -ExecutionPolicy Bypass -File tools\get-results.ps1
        powershell -ExecutionPolicy Bypass -File tools\get-results.ps1 -Open

    Output: results\results-<date-time>.csv  (+ .json backup and latest.json)

.PARAMETER Endpoint
    Override the Web app /exec URL (default: read from assets\config.js).

.PARAMETER Token
    Override the shared token (default: read from assets\config.js).

.PARAMETER OutDir
    Output folder (default: <project>\results).

.PARAMETER Open
    Open the generated CSV with the default application (usually Excel).
#>
[CmdletBinding()]
param(
    [string]$Endpoint = "",
    [string]$Token = "",
    [string]$OutDir = "",
    [switch]$Open
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not $OutDir) { $OutDir = Join-Path $projectRoot "results" }

function Read-ConfigValue {
    param([string]$Name)
    $cfgPath = Join-Path $projectRoot "assets\config.js"
    if (-not (Test-Path -LiteralPath $cfgPath)) { return "" }
    $text = [System.IO.File]::ReadAllText($cfgPath, [System.Text.Encoding]::UTF8)
    $m = [regex]::Match($text, [regex]::Escape($Name) + '\s*:\s*"([^"]*)"')
    if ($m.Success) { return $m.Groups[1].Value.Trim() }
    return ""
}

function Csv-Quote {
    param($Value)
    if ($null -eq $Value) { return '""' }
    return '"' + ([string]$Value).Replace('"', '""') + '"'
}

if (-not $Endpoint) { $Endpoint = Read-ConfigValue "SHEETS_ENDPOINT" }
if (-not $Token)    { $Token    = Read-ConfigValue "SHEETS_TOKEN" }

if (-not $Endpoint -or $Endpoint -notmatch '^https?://') {
    Write-Host "SHEETS_ENDPOINT در assets\config.js تنظیم نشده است." -ForegroundColor Red
    Write-Host "ابتدا Apps Script را مستقر کنید و آدرس /exec را در config.js بگذارید (راهنما: README.md)."
    exit 1
}

$sep = "?"
if ($Endpoint.Contains("?")) { $sep = "&" }
$url = $Endpoint + $sep + "action=results&token=" + [System.Uri]::EscapeDataString($Token)

Write-Host "در حال دریافت نتایج از سامانه..." -ForegroundColor Cyan
try {
    $wc = New-Object System.Net.WebClient
    $wc.Encoding = [System.Text.Encoding]::UTF8
    $wc.Headers.Add("User-Agent", "laptop-repair-quiz-powershell")
    $jsonText = $wc.DownloadString($url)
} catch {
    Write-Host ("خطا در ارتباط با سامانه: " + $_.Exception.Message) -ForegroundColor Red
    Write-Host "اتصال اینترنت، آدرس /exec و دسترسی «Anyone» در استقرار Apps Script را بررسی کنید."
    exit 1
}

$data = $null
try { $data = $jsonText | ConvertFrom-Json } catch { }
if ($null -eq $data) {
    Write-Host "پاسخ سامانه قابل خواندن نبود (JSON نامعتبر)." -ForegroundColor Red
    Write-Host "مطمئن شوید آدرس SHEETS_ENDPOINT به /exec ختم می‌شود و استقرار با دسترسی «Anyone» انجام شده است."
    exit 1
}
if (-not $data.ok) {
    switch ([string]$data.error) {
        "invalid_token"         { Write-Host "توکن اشتباه است: SHEETS_TOKEN در config.js باید دقیقا برابر SHARED_TOKEN در Code.gs باشد." -ForegroundColor Red }
        "server_not_configured" { Write-Host "در Code.gs مقدار SHARED_TOKEN هنوز عوض نشده است." -ForegroundColor Red }
        default                 { Write-Host ("سامانه خطا برگرداند: " + [string]$data.error) -ForegroundColor Red }
    }
    exit 1
}

$rows = @()
if ($null -ne $data.rows) { $rows = @($data.rows) }

$stamp = Get-Date -Format "yyyy-MM-dd_HH-mm-ss"
if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
$csvPath    = Join-Path $OutDir ("results-" + $stamp + ".csv")
$jsonPath   = Join-Path $OutDir ("results-" + $stamp + ".json")
$latestPath = Join-Path $OutDir "latest.json"

$headers = @(
    "زمان ثبت",
    "کد دانشجویی",
    "نام",
    "نام خانوادگی",
    "نمره",
    "از",
    "درصد",
    "مدت پاسخ‌دهی (ثانیه)",
    "شناسه ارسال",
    "گزینه‌های انتخابی (به ترتیب سؤال)"
)

$sb = New-Object System.Text.StringBuilder
[void]$sb.AppendLine((@($headers | ForEach-Object { Csv-Quote $_ }) -join ","))

foreach ($r in $rows) {
    $cells = @(
        (Csv-Quote $r.submittedAt),
        (Csv-Quote $r.code),
        (Csv-Quote $r.firstName),
        (Csv-Quote $r.lastName),
        [string]$r.score,
        [string]$r.total,
        [string]$r.percent,
        [string]$r.durationSec,
        (Csv-Quote $r.submissionId),
        (Csv-Quote $r.chosen)
    )
    [void]$sb.AppendLine(($cells -join ","))
}

$utf8Bom = New-Object System.Text.UTF8Encoding($true)
[System.IO.File]::WriteAllText($csvPath, $sb.ToString(), $utf8Bom)
[System.IO.File]::WriteAllText($jsonPath, $jsonText, $utf8Bom)
[System.IO.File]::WriteAllText($latestPath, $jsonText, $utf8Bom)

Write-Host ""
if ($rows.Count -eq 0) {
    Write-Host "هنوز هیچ پاسخی ثبت نشده است. یک فایل CSV خالی (فقط سرستون‌ها) ساخته شد." -ForegroundColor Yellow
} else {
    $scores = @($rows | ForEach-Object { [double]$_.score })
    $stats = $scores | Measure-Object -Average -Maximum -Minimum
    Write-Host ("تعداد پاسخ‌های ثبت‌شده: {0}" -f $rows.Count) -ForegroundColor Green
    Write-Host ("میانگین نمره: {0:N2} از 10   |   بیشترین: {1}   |   کمترین: {2}" -f $stats.Average, $stats.Maximum, $stats.Minimum)

    $preview = @($rows | Select-Object -First 100 | ForEach-Object {
        [PSCustomObject]@{
            "کد دانشجویی" = $_.code
            "نام"         = ($_.firstName + " " + $_.lastName)
            "نمره"        = ($_.score.ToString() + " از " + $_.total.ToString())
            "درصد"        = ($_.percent.ToString() + "%")
        }
    })
    $preview | Format-Table -AutoSize | Out-String -Width 200 | Write-Host
    if ($rows.Count -gt 100) { Write-Host ("... و {0} پاسخ دیگر (همه در فایل CSV هستند)" -f ($rows.Count - 100)) }
}

Write-Host ""
Write-Host ("فایل CSV  : " + $csvPath) -ForegroundColor Cyan
Write-Host ("پشتیبان JSON: " + $jsonPath)
Write-Host ("آخرین خروجی: " + $latestPath)

if ($Open) {
    try { Invoke-Item -LiteralPath $csvPath } catch { Write-Host "باز کردن خودکار فایل ممکن نشد." -ForegroundColor Yellow }
}
