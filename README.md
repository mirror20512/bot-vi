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

## Bảo mật

Bot 30 phút xem `ban-moi.txt` một lần và nhắn chủ bot khi có bản mới, hoặc khi thông tin trên GitHub không khớp bản đang chạy. Địa chỉ nhái (trùng đầu và đuôi với địa chỉ quen) được cảnh báo ở ví tự thêm. Chấm điểm tin MM: `S.sig`, giá sau 1, 4, 24 giờ. Quyền mua của ví lạ: tìm theo mã sự kiện của Router MYSO v3, kiểm tra lại bằng `optionInfo()` và số coin trong escrow.

## Nạp rút lớn trên sàn

Mỗi 90 giây đọc sự kiện chuyển token của ví nóng 13 sàn trên Ethereum, BNB, Base, Arbitrum (`CXH`, nguồn: Dune spellbook), bất kể ai gửi. `S.cx` giữ nạp và rút theo giờ từng sàn trong 24 giờ. Sui đọc qua GraphQL (JSON-RPC đã ngừng), Tron qua `eth_getLogs`; ví sàn hai mạng này từ Dune và DefiLlama (`ALT_CX`). Chưa thấy coin gốc của mạng và Solana.

## MAGMA (Sui)

`MAG` là mã contract duy nhất được nhận, vì có coin giả trùng tên. `MAG_W` là các ví kho, ví lớn, ví liên quan dự án; vai trò là suy từ số dư và lịch sử. Mỗi 75 giây so số dư, thấy đổi thì đọc giao dịch; ví nhận coin được tự thêm vào `S.mag.w`.

## Tìm MM

`mfNote`: ví nạp rút từ 3 coin khác nhau, tổng từ $300K trong 7 ngày, không có nhãn và không phải hợp đồng thì nhắn hỏi chủ bot, tối đa 6 ví mỗi ngày.

## Mạng ví gom

`gomPick` 15 phút một lần chọn coin có futures Binance (funding âm, giá biến động) từ danh sách Binance Alpha và CoinMarketCap; `gomRound` đọc mọi lần chuyển của các coin đó, `gomNets` gộp ví chuyển coin cho nhau và tính phần vừa gom vừa còn giữ trong 24 giờ.

## Radar làm giá

`rdTick` 5 phút một lần lấy bảng tăng, giảm, funding của futures Binance (`futAll`, `rdList`). Coin mới lọt bảng thì `rdPrep` tìm contract, đọc ngược tối đa 6 giờ chuyển coin (`gomBack`), rồi `rdText` ghép futures, tỉ lệ long short, mạng ví gom (`gomNets`), ví xả (`gomDump`) và nhật ký MM. `S.act` nhớ mỗi ví từng gom những coin nào.

## Sổ quyền mua ký quỹ

`S.op` giữ mọi escrow MYSO v3 còn hiệu lực trên 8 mạng (`OPT_ON`). `opSeen` cập nhật theo sự kiện của Router, `opBack` dò ngược 150 ngày, `opTick` 10 phút một lần so giá thị trường với giá mua và hạn. Escrow phải thật sự giữ coin mới được ghi.

## Ẩn top coin (4.5)

Bật sẵn: không báo lệnh thường của top 20 CoinMarketCap (tự cập nhật) và BTC, ETH, SOL, BNB, HYPE, USDT, USDC, DAI, WBTC, WETH, WHYPE. Các coin này chỉ báo khi giá giật từ 10% trong 1 giờ, bị hack, hoặc mất peg. Altcoin khác và ví tự thêm tay báo đủ. Chỉnh ở Cài đặt → 🙈 Top coin, hoặc gõ `/an PEPE`.

## Canh mất peg (4.3)

Mỗi phút đo 105 token (stablecoin, coin bọc, coin stake) trên 9 mạng. Giá lấy theo tỉ lệ ngay trong pool DEX (DexScreener), đối chiếu với giá chung DefiLlama. Chỉ báo khi lệch hai lượt liền. Mặc định: stablecoin từ 1%, coin bọc và stake từ 2%. Coin stake so với tỉ lệ bình thường mấy ngày qua. Chỉnh ở Cài đặt → ⚖️ Mất peg. Lệnh: `/peg`, `/peg 0x... ETH`, `/peg xoa 0x...`.

## Canh hack (4.4)

Mỗi phút quét mọi coin CoinMarketCap đang xếp hạng (2 lần gọi, khoảng 120 GB nhận về mỗi tháng), hai kênh Telegram công khai (Defimon, ZachXBT), và 5 phút một lần danh sách hack của DefiLlama. Coin rơi từ 30% trong vài phút thì đối chiếu giá DEX, đọc 10 phút giao dịch gần nhất xem có in thêm coin, ví nào xả. Gửi bảng quét im lặng mỗi giờ. Không đọc được X. Chỉnh ở Cài đặt → 🛡 Canh hack, lệnh `/hack`.

## Tin gọn (4.6)

Bật sẵn: tin MM, làm giá, nạp rút sàn, radar, mạng gom và smart money bỏ dòng giải thích và dòng lặp. Tin hack, mất peg và ví tự thêm giữ nguyên. Tắt ở Cài đặt → ✂️ Tin gọn.

## Bản 4.6.1

Khoảng nhớ của canh hack, top coin và peg dài theo nhịp quét (`beat`), vì bot tự giãn nhịp khi gần hết băng thông. Coin bọc nhận theo `WRAP`, nên WLFI, WBT... không bị coi là coin bọc. Tin gấp (giá trị từ 1e12) chen lên đầu hàng chờ.
