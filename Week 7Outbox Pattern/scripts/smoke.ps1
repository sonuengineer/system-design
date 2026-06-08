# Week 7 — Outbox Pattern smoke test
$ErrorActionPreference = 'Stop'
$Base   = 'http://localhost:3000'
$Broker = 'http://localhost:4080'
$Worker = 'http://localhost:3071'

function Show($label, $body) {
    Write-Host "=== $label ===" -ForegroundColor Cyan
    if ($body) { Write-Host $body }
    Write-Host ""
}

function Post-Order($productId, $qty) {
    $body = '{"product_id":' + $productId + ',"quantity":' + $qty + '}'
    $body | curl.exe -s -X POST "$Base/orders" -H 'Content-Type: application/json' --data-binary '@-'
}

Show '1. health (order-service)'  (curl.exe -s "$Base/health")
Show '2. health (broker)'          (curl.exe -s "$Broker/health")

Write-Host '=== 3. Create 3 orders ===' -ForegroundColor Cyan
for ($i = 1; $i -le 3; $i++) {
    $r = Post-Order $i $i
    Write-Host "  order $i => $r"
}
Write-Host ""

Start-Sleep -Seconds 3

Show '4. outbox (after worker tick)'  (curl.exe -s "$Base/outbox/all")
Show '5. broker messages'             (curl.exe -s "$Broker/messages?limit=5")
Show '6. worker stats'                (curl.exe -s "$Worker/stats")
Show '7. orders list'                 (curl.exe -s "$Base/orders")

Show '8. failure injection: KILL broker' (curl.exe -s -X POST "$Broker/kill")
for ($i = 1; $i -le 2; $i++) {
    $r = Post-Order $i 1
    Write-Host "  order while broker killed: $r"
}
Start-Sleep -Seconds 4
Show '9. outbox (broker dead, should have pending)' (curl.exe -s "$Base/outbox/pending")
Show '10. worker stats (failures climbing)'          (curl.exe -s "$Worker/stats")

Show '11. REVIVE broker' (curl.exe -s -X POST "$Broker/revive")
Start-Sleep -Seconds 5
Show '12. outbox (should drain to 0 pending)'  (curl.exe -s "$Base/outbox/all")
Show '13. broker messages (total ever received)' (curl.exe -s "$Broker/messages?limit=20")
Show '14. worker stats (final)'                  (curl.exe -s "$Worker/stats")
