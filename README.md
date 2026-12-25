# Bot Telegram theo dõi ví

Theo dõi ví trên Hyperliquid và các mạng EVM, báo về Telegram. Chỉ đọc dữ liệu công khai, không dùng private key.

- `bot.mjs`: mã nguồn đọc được. `cai-dat.sh`: bộ cài cho Ubuntu, bên trong là chính `bot.mjs` đã rút gọn và nén.
- Token Telegram và mã chủ bot không nằm trong kho này.

## Cập nhật

Chủ bot bấm 🩺 Tình trạng → ⬆️ Cập nhật. `ban-moi.txt` ghi số phiên bản, sha256 của `bot.min.mjs` và nội dung thay đổi. `cap-nhat.sh` (chạy ngoài bot) tải, đối chiếu, thay file và tự quay lại bản cũ nếu bản mới không chạy được.
