@echo off
title KMA Planner - QLDT Relay (Cloudflare Tunnel)
cd /d "%~dp0.."
git pull --ff-only >nul 2>nul
echo Dang khoi dong QLDT Relay + Cloudflare Tunnel (HTTP/2)...
echo Cap nhat lich xong thi bam Ctrl+C hoac dong cua so nay de tat.
echo.
node scripts\qldtRelay.js
pause
