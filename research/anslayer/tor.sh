#!/bin/bash
sudo apt-get update -qq
sudo apt-get install -y -qq tor
(tor --daemon 2>/dev/null || sudo service tor start || true)
sleep 6
echo "== google"
curl -sS --socks5-hostname 127.0.0.1:9050 -m 35 -D - -o /tmp/g.txt https://anslayer.com/anime/public/google.php | head -15
head -c 200 /tmp/g.txt; echo
echo "== search"
curl -sS --socks5-hostname 127.0.0.1:9050 -m 35 -H 'Client-Id: android-app2' -H 'Client-Secret: 7befba6263cc14c90d2f1d6da2c5cf9b251bfbbd' -H 'Accept: application/json' -o /tmp/s.txt -w 'status %{http_code}\n' 'https://anslayer.com/anime/public/animes/get-published-animes?json=%7B%22list_type%22%3A%22anime_list%22%2C%22anime_name%22%3A%22naruto%22%2C%22limit%22%3A3%7D'
head -c 400 /tmp/s.txt; echo
echo "== ab-hunter"
curl -sS --socks5-hostname 127.0.0.1:9050 -m 35 -o /dev/null -w 'status %{http_code} ct %{content_type}\n' -H 'Range: bytes=0-1023' 'https://b3.ab-hunter.com:8443/naruto/1/s.mp4?token=aA1BNjGM8tBbTbl2IBvRbw&expires=1797550876&?'
echo "== ab-hunter direct"
curl -sS -m 25 -o /dev/null -w 'status %{http_code} ct %{content_type}\n' -H 'Range: bytes=0-1023' 'https://b3.ab-hunter.com:8443/naruto/1/s.mp4?token=aA1BNjGM8tBbTbl2IBvRbw&expires=1797550876&?'
