param([Parameter(Mandatory)][ValidatePattern('^COM[0-9]+$')][string]$Port)
$ErrorActionPreference = 'Stop'
function Get-PicoInstance {
    $devices = @(Get-CimInstance Win32_SerialPort | Where-Object { $_.DeviceID -eq $Port -and $_.PNPDeviceID -like 'USB\VID_2E8A*' })
    if ($devices.Count -ne 1) { throw "Select the physical Raspberry Pi USB serial port on this computer." }
    return $devices[0].PNPDeviceID.ToUpperInvariant()
}
$instance = Get-PicoInstance
function Get-AtCrc([string]$Body) {
    $crc = 65535
    foreach ($b in [Text.Encoding]::ASCII.GetBytes($Body)) {
        $crc = $crc -bxor ([int]$b -shl 8)
        for ($i = 0; $i -lt 8; $i++) {
            if ($crc -band 32768) { $crc = (($crc -shl 1) -bxor 4129) -band 65535 }
            else { $crc = ($crc -shl 1) -band 65535 }
        }
    }
    return $crc.ToString('X4')
}
$link = [System.IO.Ports.SerialPort]::new($Port,115200,'None',8,'One')
$link.DtrEnable = $true
$link.ReadTimeout = 250
$link.WriteTimeout = 1500
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $bytes = [Text.Encoding]::UTF8.GetBytes($instance)
    $digest = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','').ToLowerInvariant()
} finally { $sha.Dispose() }
$mutex = [Threading.Mutex]::new($false, "Global\AT.Device.$digest")
$owned = $false
try {
    try { $owned = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned = $true }
    if (!$owned) { throw 'The Pico instance is in use.' }
    $link.Open()
    Start-Sleep -Milliseconds 300
    if ((Get-PicoInstance) -cne $instance) { throw 'Pico instance changed before SYNC.' }
    $nonce = [Guid]::NewGuid().ToString('N')
    $body = "AT1|Q|0|SYNC|$nonce"
    $link.WriteLine('')
    $link.WriteLine("$body*$(Get-AtCrc $body)")
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $verified = $false
    while ($watch.Elapsed.TotalSeconds -lt 5 -and !$verified) {
        try { $line = $link.ReadLine().TrimEnd([char]13) } catch [TimeoutException] { continue }
        $split = $line.LastIndexOf('*')
        if ($split -lt 0) { continue }
        $reply = $line.Substring(0,$split)
        if (!$reply.StartsWith("AT1|R|0|OK|NONE,N,SW,$nonce,at-diag.1,1,")) { continue }
        $fields = $reply.Split('|')[4].Split(',')
        $verified = $line.Substring($split+1) -ceq (Get-AtCrc $reply) -and $fields.Count -eq 20 -and $fields[7] -eq 'SYNCED' -and $fields[8] -eq 'UNARMED' -and $fields[10] -eq '0' -and $fields[14] -eq '0'
    }
    if (!$verified) { throw 'No matching idle diagnostic Pico handshake. BREAK was not sent.' }
    if ((Get-PicoInstance) -cne $instance) { throw 'Pico instance changed before BREAK.' }
    Write-Output 'Idle AT1 identity verified. Requesting BREAK.'
    try { $link.BreakState = $true }
    catch { throw "Requesting BREAK returned an error. Reconnect the bridge and probe the console before retrying. $($_.Exception.GetBaseException().Message)" }
    Start-Sleep -Milliseconds 250
    if ($link.IsOpen) {
        try { $link.BreakState = $false }
        catch {
            $cause = $_.Exception.GetBaseException()
            if ($cause -isnot [System.InvalidOperationException] -and $cause -isnot [System.IO.IOException]) { throw }
            Write-Warning "BREAK was requested. Releasing BREAK on the original handle returned: $($cause.Message)"
        }
    }
    Write-Output 'Reconnect the bridge to the enumerated Pico USB serial port. Confirm the raw REPL banner before treating maintenance entry as successful.'
}
finally {
    $link.Dispose()
    if ($owned) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
