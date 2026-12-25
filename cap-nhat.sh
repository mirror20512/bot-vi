#!/bin/bash
# Chạy bằng root khi chủ bot bấm "Cập nhật". Bot chỉ ghi được một tờ yêu cầu gồm mã vân tay của bản đã duyệt;
# việc tải, đối chiếu, thay file và quay lại bản cũ đều do script này làm. Mã tải về không bao giờ chạy bằng root.
set -uo pipefail
DIR=/opt/walletbot; URL=https://raw.githubusercontent.com/mirror20512/bot-vi/main
Q=$DIR/data/cap-nhat; ALIVE=$DIR/data/song; WAIT=120
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
want=""; [ -f $Q ] && [ ! -L $Q ] && want=$(timeout 5 head -c 64 $Q | tr -cd 0-9a-f); rm -rf $Q
cur=$(cat $DIR/phien-ban 2>/dev/null || echo 0)
end() { printf '%s %s %s\n' "$(date +%s)" "$1" "$2" > $DIR/ket-qua.new; chmod 644 $DIR/ket-qua.new; mv $DIR/ket-qua.new $DIR/ket-qua; exit 0; }
[[ "$want" =~ ^[0-9a-f]{64}$ ]] || end loi yeu-cau-sai
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
get() { curl -fsS --proto =https --max-time 60 --max-filesize 3000000 --retry 3 "$URL/$1" -o "$T/$1"; }
get ban-moi.txt && get bot.min.mjs || end loi khong-tai-duoc
ver=$(sed -n 1p "$T/ban-moi.txt" | tr -d '\r'); sum=$(sed -n 2p "$T/ban-moi.txt" | tr -d '\r')
[[ "$ver" =~ ^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || end loi phien-ban-sai
[ "$sum" = "$want" ] || end loi khong-khop-ban-da-duyet
[ "$(sha256sum "$T/bot.min.mjs" | cut -d' ' -f1)" = "$want" ] || end loi sai-van-tay
[ "$ver" != "$cur" ] && [ "$(printf '%s\n%s\n' "$cur" "$ver" | sort -V | tail -1)" = "$ver" ] || end loi khong-moi-hon
cp -f $DIR/bot.mjs $DIR/bot.cu.mjs || end loi khong-luu-duoc-ban-cu
install -m 644 "$T/bot.min.mjs" $DIR/bot.mjs.new && mv $DIR/bot.mjs.new $DIR/bot.mjs || end loi khong-ghi-duoc
systemctl restart walletbot
# Bản mới phải nối được Telegram và tự ghi đúng số phiên bản, không thì trả lại bản cũ
for ((i = 0; i < WAIT; i += 3)); do
  sleep 3
  if [ -f $ALIVE ] && [ ! -L $ALIVE ] && [ "$(timeout 5 head -c 20 $ALIVE)" = "$ver" ]; then
    sleep 10; if systemctl is-active -q walletbot; then echo "$ver" > $DIR/phien-ban; end xong "$ver"; fi
  fi
done
mv $DIR/bot.cu.mjs $DIR/bot.mjs; systemctl restart walletbot; end tra-lai "$ver"
