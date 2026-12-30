# Thiết lập QLĐT Relay + Cloudflare Tunnel (Tên miền cố định)

Vì máy chủ `qldt.actvn.edu.vn` chặn IP datacenter/cloud (HTTP 403), bạn có thể giữ web chính chạy 24/7 trên **Vercel**, còn lúc nào cần đăng nhập hoặc hết kỳ bấm **Cập nhật lịch mới nhất** từ QLĐT thì bật máy tính ở nhà chạy 1 lệnh `npm run relay` qua **Cloudflare Named Tunnel** với tên miền cố định.

## Bước 1: Tạo Cloudflare Named Tunnel gắn tên miền cố định (làm 1 lần duy nhất)

1. Vào [Cloudflare Zero Trust](https://one.dash.cloudflare.com/) → **Networks** → **Tunnels** → **Create a tunnel** → chọn **Cloudflared**.
2. Đặt tên tunnel (VD: `kma-qldt-relay`) → bấm **Save tunnel**.
3. Copy chuỗi **Tunnel Token** (phần sau `--token ...`, giữ bí mật, không chia sẻ).
4. Chuyển sang tab **Public Hostname** → **Add a public hostname**:
   - **Subdomain**: `qldt-relay`
   - **Domain**: chọn tên miền của bạn đang gắn trên Cloudflare (VD: `tenmiencuaban.com` → URL cố định sẽ là `https://qldt-relay.tenmiencuaban.com`)
   - **Type**: `HTTP`
   - **URL**: `127.0.0.1:8787`
5. Bấm **Save hostname**.

## Bước 2: Cài `cloudflared` trên máy tính ở nhà (làm 1 lần duy nhất)

- **Windows (PowerShell):**
  ```powershell
  winget install --id Cloudflare.cloudflared
  ```
- **macOS:**
  ```bash
  brew install cloudflared
  ```
- **Ubuntu/Debian:**
  ```bash
  curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb -o cloudflared.deb && sudo dpkg -i cloudflared.deb
  ```

## Bước 3: Tạo file `.env.relay` trên máy tính ở nhà (làm 1 lần duy nhất)

1. Sinh một mã bí mật 64 ký tự:
   ```bash
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```
2. Copy `.env.relay.example` thành `.env.relay` (file này đã nằm trong `.gitignore`, không bao giờ bị commit lên GitHub) và điền 2 giá trị:
   ```env
   QLDT_RELAY_SECRET=<mã-bí-mật-vừa-sinh>
   CLOUDFLARE_TUNNEL_TOKEN=<token-tunnel-ở-bước-1>
   QLDT_RELAY_PORT=8787
   QLDT_UPSTREAM_URL=http://qldt.actvn.edu.vn
   ```

## Bước 4: Gắn biến môi trường trên Vercel (làm 1 lần duy nhất)

Vào **Vercel Project → Settings → Environment Variables**, thêm 2 biến (cho Production):

- `QLDT_BASE_URL` = `https://qldt-relay.tenmiencuaban.com` *(không có dấu `/` ở cuối)*
- `QLDT_RELAY_SECRET` = `<đúng mã bí mật trong .env.relay ở Bước 3>`

Bấm **Redeploy** bản mới nhất trên Vercel.

## Cách dùng mỗi khi hết kỳ / cần cập nhật lịch

1. Bật máy tính ở Việt Nam, chạy đúng 1 lệnh:
   ```bash
   npm run relay
   ```
   *(Hoặc trên Windows: nháy đúp file `scripts/start-qldt-relay.bat`)*
2. Mở web KMA Planner trên điện thoại hoặc máy tính → **Cài đặt** → **Cập nhật lịch học mới nhất** → chọn tab **Tài khoản QLĐT** (hoặc tải danh sách lớp trong **Xếp lịch học ảo**).
3. Cập nhật xong thì bấm `Ctrl + C` (hoặc đóng cửa sổ) và tắt máy tính bình thường. Toàn bộ lịch đã lưu trong trình duyệt, Web Push/AI vẫn hoạt động 24/7 trên Vercel.

## Bảo mật
- Relay chỉ lắng nghe trên `127.0.0.1:8787`, chỉ chấp nhận request có header `x-qldt-relay-secret` khớp chính xác (so sánh `timingSafeEqual`).
- Relay chỉ chuyển tiếp đúng đường dẫn `/CMCSoft.IU.Web.Info/*` tới `qldt.actvn.edu.vn`, lọc bỏ các header proxy (`x-forwarded-for`, `cf-connecting-ip`, `x-qldt-relay-secret`) và không log mật khẩu hay cookie.
