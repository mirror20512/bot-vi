# Bot Telegram theo dõi ví

Theo dõi ví trên Hyperliquid và các mạng EVM, báo về Telegram. Chỉ đọc dữ liệu công khai, không dùng private key.

- `bot.mjs`: mã nguồn đọc được. `cai-dat.sh`: bộ cài cho Ubuntu, bên trong là chính `bot.mjs` đã rút gọn và nén.
- Token Telegram và mã chủ bot không nằm trong kho này.

- Ví MM (DWF Labs, Wintermute, Jump, GSR, Cumberland, Amber): địa chỉ có nhãn công khai, ghi (?) nếu chỉ theo bên thứ ba, danh sách ở `MMS` trong `bot.mjs`. Báo thêm/rút thanh khoản, quyền mua (đọc `optionInfo()` của escrow kiểu MYSO), rồi theo coin đó 72 giờ. Đây là dấu hiệu, không phải bằng chứng thao túng.
- Dòng tiền MM: cộng 24 giờ mọi ví cùng hãng (từ 1.000$ mỗi lệnh, trừ chiều ngược lại), báo từ 0,5% vốn hoá. Futures của coin MM vừa đụng tới xem 10 phút một lần. Coin đổi mã futures: `/futures MÃCŨ MÃMỚI`.

## Cập nhật

Chủ bot bấm 🩺 Tình trạng → ⬆️ Cập nhật. `ban-moi.txt` ghi số phiên bản, sha256 của `bot.min.mjs` và nội dung thay đổi. `cap-nhat.sh` (chạy ngoài bot) tải, đối chiếu, thay file và tự quay lại bản cũ nếu bản mới không chạy được.

## Sao lưu

Mỗi tối bot gửi chủ bot một file `sao-luu-*.json`. Ví của chủ bot để dạng đọc được; ví của khách mã hoá AES-256-GCM bằng mã chủ bot. Chuyển tiếp file cho bot mới để khôi phục.
