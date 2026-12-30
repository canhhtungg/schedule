# Thiết lập QLĐT Relay + Cloudflare Tunnel (URL cố định)

Vì máy chủ `qldt.actvn.edu.vn` chặn IP datacenter/cloud (HTTP 403), bạn giữ web chính chạy 24/7 trên **Vercel**, còn lúc nào cần đăng nhập hoặc hết kỳ bấm **Cập nhật lịch mới nhất** từ QLĐT thì bật máy tính ở nhà chạy `npm run relay` (hoặc nháy đúp file `.bat` ngoài Desktop).

---

## Cách A (Khuyên dùng — Miễn phí 100%, không cần mua tên miền)

Dùng một **Cloudflare Worker Router (`*.workers.dev`)** làm địa chỉ cố định cho Vercel + **Cloudflare Quick Tunnel** trên máy nhà:

1. Trên Vercel gắn cố định 2 biến môi trường (1 lần duy nhất):
   - `QLDT_BASE_URL` = `https://kma-qldt-relay.<subdomain>.workers.dev`
   - `QLDT_RELAY_SECRET` = `<mã bí mật 64 ký tự>`
2. Trên máy tính ở nhà (mạng Việt Nam):
   - Cài `cloudflared` (Windows: `winget install --id Cloudflare.cloudflared`, macOS: `brew install cloudflared`).
   - Tạo file `.env.relay` (đã nằm trong `.gitignore`, không bị commit):
     ```env
     QLDT_RELAY_SECRET=<đúng mã bí mật trên Vercel>
     QLDT_RELAY_ROUTER_URL=https://kma-qldt-relay.<subdomain>.workers.dev
     QLDT_RELAY_PORT=8787
     QLDT_UPSTREAM_URL=http://qldt.actvn.edu.vn
     ```
3. Mỗi lần cần cập nhật lịch: chạy `npm run relay` (hoặc nháy đúp file `Bat-QLDT-Relay.bat` ngoài Desktop).
   - Script tự mở relay nội bộ (`127.0.0.1:8787`), tự mở Quick Tunnel `*.trycloudflare.com`, rồi tự đăng ký URL mới lên Worker Router trong ~2 giây.
   - Khi cập nhật xong trên web/điện thoại, bấm `Ctrl + C` (hoặc đóng cửa sổ) — script tự gỡ đăng ký trên Worker và tắt máy bình thường.

---

## Cách B (Nếu bạn có tên miền riêng gắn trên Cloudflare — Named Tunnel)

1. Vào [Cloudflare Zero Trust](https://one.dash.cloudflare.com/) → **Networks** → **Tunnels** → **Create a tunnel** → chọn **Cloudflared**.
2. Copy **Tunnel Token** và thêm **Public Hostname** (VD `qldt-relay.<tenmiencuaban>`) trỏ về `HTTP` → `127.0.0.1:8787`.
3. Tạo file `.env.relay` trên máy nhà:
   ```env
   QLDT_RELAY_SECRET=<mã bí mật 64 ký tự>
   CLOUDFLARE_TUNNEL_TOKEN=<token tunnel>
   QLDT_RELAY_PORT=8787
   QLDT_UPSTREAM_URL=http://qldt.actvn.edu.vn
   ```
4. Trên Vercel đặt `QLDT_BASE_URL=https://qldt-relay.<tenmiencuaban>` và `QLDT_RELAY_SECRET` trùng khớp rồi Redeploy.

---

## Bảo mật
- Relay chỉ lắng nghe trên `127.0.0.1:8787`, chỉ chấp nhận request có header `x-qldt-relay-secret` khớp chính xác (so sánh `timingSafeEqual`).
- Worker Router chỉ cho phép đăng ký URL dạng `https://*.trycloudflare.com` (chống SSRF) và tự động hết hạn sau 12 giờ nếu máy tắt đột ngột.
- Relay chỉ chuyển tiếp đúng đường dẫn `/CMCSoft.IU.Web.Info/*` tới `qldt.actvn.edu.vn`, lọc bỏ các header proxy (`x-forwarded-for`, `cf-connecting-ip`, `x-qldt-relay-secret`) và không log mật khẩu hay cookie.
