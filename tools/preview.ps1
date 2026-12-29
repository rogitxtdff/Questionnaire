<#
.SYNOPSIS
    Local preview server for the quiz (no Google account needed).

.DESCRIPTION
    Serves the site at http://127.0.0.1:<Port>/ and mimics the Apps Script endpoint
    at /exec, storing preview submissions in preview-data\results.json.

    Use this to walk through the whole quiz before you set up Google Sheets.
    Leave the window open while testing; press Ctrl+C to stop.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File tools\preview.ps1
    powershell -ExecutionPolicy Bypass -File tools\preview.ps1 -Port 9000 -Open
#>
[CmdletBinding()]
param(
    [int]$Port = 8080,
    [switch]$Open
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$projectRoot = Split-Path -Parent $PSScriptRoot
$dataDir     = Join-Path $projectRoot "preview-data"
$dataFile    = Join-Path $dataDir "results.json"
$previewToken = "preview-token"
$answerKey   = @(1, 3, 0, 2, 1, 3, 0, 2, 1, 3)
$questionCount = 10

$MIME = @{
    ".html" = "text/html; charset=utf-8"
    ".js"   = "text/javascript; charset=utf-8"
    ".css"  = "text/css; charset=utf-8"
    ".json" = "application/json; charset=utf-8"
    ".woff2" = "font/woff2"
    ".svg"  = "image/svg+xml"
    ".png"  = "image/png"
    ".ico"  = "image/x-icon"
    ".md"   = "text/markdown; charset=utf-8"
}

# ---------------------------------------------------------------- helpers

function Send-Bytes {
    param($Stream, [int]$Status, [string]$ContentType, [byte[]]$Body)
    $head = "HTTP/1.1 $Status OK`r`nContent-Type: $ContentType`r`nContent-Length: $($Body.Length)`r`nCache-Control: no-store`r`nConnection: close`r`n`r`n"
    $hb = [System.Text.Encoding]::ASCII.GetBytes($head)
    $Stream.Write($hb, 0, $hb.Length)
    if ($Body.Length -gt 0) { $Stream.Write($Body, 0, $Body.Length) }
    $Stream.Flush()
}

function Send-Json {
    param($Stream, $Object)
    $json = $Object | ConvertTo-Json -Depth 6 -Compress
    Send-Bytes $Stream 200 "application/json; charset=utf-8" ([System.Text.Encoding]::UTF8.GetBytes($json))
}

function Send-Text {
    param($Stream, [int]$Status, [string]$Text)
    Send-Bytes $Stream $Status "text/plain; charset=utf-8" ([System.Text.Encoding]::UTF8.GetBytes($Text))
}

function Read-Request {
    param($Stream)
    $ms = New-Object System.IO.MemoryStream
    $one = New-Object byte[] 1
    $state = 0
    while ($true) {
        $n = $Stream.Read($one, 0, 1)
        if ($n -le 0) { return $null }
        $ms.WriteByte($one[0])
        $b = $one[0]
        if (($state -eq 0 -or $state -eq 2) -and $b -eq 13) { $state = $state + 1 }
        elseif (($state -eq 1 -or $state -eq 3) -and $b -eq 10) {
            $state = $state + 1
            if ($state -eq 4) { break }
        }
        else { $state = 0 }
    }
    $headerText = [System.Text.Encoding]::ASCII.GetString($ms.ToArray())
    $lines = $headerText -split "`r`n"
    $parts = $lines[0].Split(' ')
    if ($parts.Length -lt 2) { return $null }

    $headers = @{}
    for ($i = 1; $i -lt $lines.Length; $i++) {
        $idx = $lines[$i].IndexOf(':')
        if ($idx -gt 0) { $headers[$lines[$i].Substring(0, $idx).Trim().ToLower()] = $lines[$i].Substring($idx + 1).Trim() }
    }
    $len = 0
    if ($headers.ContainsKey("content-length")) { $len = [int]$headers["content-length"] }

    $bodyBytes = New-Object byte[] $len
    $read = 0
    while ($read -lt $len) {
        $n = $Stream.Read($bodyBytes, $read, $len - $read)
        if ($n -le 0) { break }
        $read += $n
    }
    $body = ""
    if ($read -gt 0) { $body = [System.Text.Encoding]::UTF8.GetString($bodyBytes, 0, $read) }

    return @{ Method = $parts[0]; Target = $parts[1]; Headers = $headers; Body = $body }
}

function Normalize-Code {
    param([string]$Text)
    $sb = New-Object System.Text.StringBuilder
    foreach ($ch in ([string]$Text).ToCharArray()) {
        $p = "۰۱۲۳۴۵۶۷۸۹".IndexOf($ch)
        if ($p -ge 0) { [void]$sb.Append([string]$p); continue }
        $a = "٠١٢٣٤٥٦٧٨٩".IndexOf($ch)
        if ($a -ge 0) { [void]$sb.Append([string]$a); continue }
        if ([char]::IsWhiteSpace($ch) -or $ch -eq [char]0x200C -or $ch -eq '_' -or $ch -eq '.' -or $ch -eq '-') { continue }
        [void]$sb.Append([char]::ToLowerInvariant($ch))
    }
    return $sb.ToString()
}

function Load-Rows {
    if (-not (Test-Path -LiteralPath $dataFile)) { return @() }
    try {
        $text = [System.IO.File]::ReadAllText($dataFile, [System.Text.Encoding]::UTF8)
        if (-not $text.Trim()) { return @() }
        return @($text | ConvertFrom-Json)
    } catch { return @() }
}

function Save-Rows {
    param($Rows)
    if (-not (Test-Path -LiteralPath $dataDir)) { New-Item -ItemType Directory -Path $dataDir -Force | Out-Null }
    if (@($Rows).Count -eq 0) { $json = "[]" }
    else { $json = ConvertTo-Json -InputObject @($Rows) -Depth 6 }
    [System.IO.File]::WriteAllText($dataFile, $json, (New-Object System.Text.UTF8Encoding($false)))
}

function Get-QueryParam {
    param([string]$Query, [string]$Name)
    foreach ($pair in ($Query -split '&')) {
        $kv = $pair -split '=', 2
        if ($kv.Length -eq 2 -and $kv[0] -eq $Name) { return [System.Uri]::UnescapeDataString($kv[1]) }
    }
    return ""
}

function Handle-Results {
    param($Stream, [string]$Token)
    if ($Token -ne $previewToken) { Send-Json $Stream @{ ok = $false; error = "invalid_token" }; return }
    $rows = @(Load-Rows)
    Send-Json $Stream @{ ok = $true; count = $rows.Count; rows = $rows }
}

function Handle-Submit {
    param($Stream, [string]$BodyText)
    $p = $null
    try { $p = $BodyText | ConvertFrom-Json } catch { }
    if ($null -eq $p) { Send-Json $Stream @{ ok = $false; error = "bad_request" }; return }

    if ([string]$p.action -eq "results") { Handle-Results $Stream ([string]$p.token); return }
    if ([string]$p.token -ne $previewToken) { Send-Json $Stream @{ ok = $false; error = "invalid_token" }; return }

    $code = Normalize-Code ([string]$p.code)
    $first = ([string]$p.firstName).Trim()
    $last  = ([string]$p.lastName).Trim()
    $subId = [string]$p.submissionId
    if ($code -notmatch '^[a-z0-9]{3,20}$' -or $first.Length -lt 2 -or $last.Length -lt 2 -or $subId -notmatch '^[A-Za-z0-9_-]{4,80}$') {
        Send-Json $Stream @{ ok = $false; error = "invalid_payload" }; return
    }

    $answers = @($p.answers)
    if ($answers.Count -ne $questionCount) { Send-Json $Stream @{ ok = $false; error = "invalid_payload" }; return }

    $score = 0
    $chosen = @()
    for ($i = 0; $i -lt $questionCount; $i++) {
        $item = $answers[$i]
        $c = $null
        if ($null -ne $item -and $null -ne $item.chosen) {
            $c = [int]$item.chosen
            if ($c -lt 0 -or $c -gt 3) { Send-Json $Stream @{ ok = $false; error = "invalid_payload" }; return }
        }
        if ($null -eq $c) { $chosen += "" } else { $chosen += [string]$c }
        if ($null -ne $c -and $c -eq $answerKey[$i]) { $score++ }
    }

    $rows = @(Load-Rows)
    $existing = $null
    foreach ($r in $rows) {
        if ((Normalize-Code ([string]$r.code)) -eq $code) { $existing = $r; break }
    }
    if ($null -ne $existing) {
        if ([string]$existing.submissionId -eq $subId) {
            Send-Json $Stream @{ ok = $true; duplicate = $true; alreadyRecorded = $true; score = [int]$existing.score; total = $questionCount }
        } else {
            Send-Json $Stream @{ ok = $true; duplicate = $true; alreadyRecorded = $true }
        }
        return
    }

    $row = [PSCustomObject]@{
        submittedAt  = (Get-Date -Format "yyyy-MM-dd HH:mm:ss")
        code         = $code
        firstName    = $first
        lastName     = $last
        score        = $score
        total        = $questionCount
        percent      = [int]($score * 100 / $questionCount)
        durationSec  = [int]$(if ($null -ne $p.durationSec) { $p.durationSec } else { 0 })
        submissionId = $subId
        chosen       = ($chosen -join ",")
        startedAt    = [string]$p.startedAt
        finishedAt   = [string]$p.finishedAt
    }
    $rows = @($rows) + @($row)
    Save-Rows $rows
    Send-Json $Stream @{ ok = $true; duplicate = $false; alreadyRecorded = $false; score = $score; total = $questionCount }
}

# ---------------------------------------------------------------- server loop

$listener = $null
try {
    $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)
    $listener.Start()
} catch {
    Write-Host ("پورت {0} در دسترس نیست. یک پورت دیگر با -Port امتحان کنید (مثلا -Port 9000)." -f $Port) -ForegroundColor Red
    exit 1
}

$baseUrl = "http://127.0.0.1:$Port/"
Write-Host ""
Write-Host "  پیش‌نمایش محلی آزمون آماده است:" -ForegroundColor Green
Write-Host ("  " + $baseUrl) -ForegroundColor Cyan
Write-Host ("  نتایج پیش‌نمایش در این فایل ذخیره می‌شود: " + $dataFile)
Write-Host "  برای پایان، Ctrl+C را بزنید."
Write-Host ""

if ($Open) { try { Start-Process $baseUrl } catch { } }

try {
    while ($true) {
        $client = $listener.AcceptTcpClient()
        try {
            $stream = $client.GetStream()
            $stream.ReadTimeout = 5000
            $stream.WriteTimeout = 5000
            $req = Read-Request $stream
            if ($null -eq $req) { continue }

            $target = $req.Target
            $path = $target
            $query = ""
            $qi = $path.IndexOf('?')
            if ($qi -ge 0) { $query = $path.Substring($qi + 1); $path = $path.Substring(0, $qi) }
            $path = [System.Uri]::UnescapeDataString($path)

            if ($path -eq "/exec") {
                if ($req.Method -eq "POST") { Handle-Submit $stream $req.Body }
                elseif ((Get-QueryParam $query "action") -eq "results") { Handle-Results $stream (Get-QueryParam $query "token") }
                elseif ((Get-QueryParam $query "action") -eq "ping") { Send-Json $stream @{ ok = $true; service = "laptop-repair-basics" } }
                else { Send-Text $stream 200 "Preview endpoint is running." }
                continue
            }

            if ($path -eq "/assets/config.js") {
                $cfg = 'window.QUIZ_CONFIG = {"SHEETS_ENDPOINT":"' + $baseUrl + 'exec","SHEETS_TOKEN":"' + $previewToken + '","QUIZ_ID":"laptop-repair-basics","REQUEST_TIMEOUT_MS":8000};'
                Send-Bytes $stream 200 "text/javascript; charset=utf-8" ([System.Text.Encoding]::UTF8.GetBytes($cfg))
                continue
            }

            if ($path -eq "/") { $path = "/index.html" }
            $rel = $path.TrimStart('/').Replace('/', [System.IO.Path]::DirectorySeparatorChar)
            $full = [System.IO.Path]::GetFullPath((Join-Path $projectRoot $rel))
            $rootFull = [System.IO.Path]::GetFullPath($projectRoot)

            if (-not $full.StartsWith($rootFull, [System.StringComparison]::OrdinalIgnoreCase)) {
                Send-Text $stream 403 "Forbidden"
            } elseif (Test-Path -LiteralPath $full -PathType Leaf) {
                $ext = [System.IO.Path]::GetExtension($full).ToLowerInvariant()
                $ct = $MIME[$ext]
                if (-not $ct) { $ct = "application/octet-stream" }
                Send-Bytes $stream 200 $ct ([System.IO.File]::ReadAllBytes($full))
            } else {
                Send-Text $stream 404 "Not found"
            }
        } catch {
            # A broken request should never stop the preview server.
        } finally {
            try { $client.Close() } catch { }
        }
    }
} finally {
    try { $listener.Stop() } catch { }
}
