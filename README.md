# Skaner 3D MaD3D

Własna aplikacja Łukasza (MaD3D) do skanowania 3D telefonem: fotogrametria
offline (OpenCV ORB + sylwetki AI), obiekt na ścianie, skala z monety,
eksport STL/OBJ/3MF pod Bambu Lab P2S.

## Aktualizacje w aplikacji

Jak w Muszce i Rzutniku: APK zawiera shell startowy i wersję wbudowaną.
Nowsza wersja to jeden lekki plik HTML (`skaner-v<wersja>.html`, ok. 230 KB)
serwowany z GitHub Pages tego repo; aplikacja sprawdza `manifest.json`,
pobiera paczkę, weryfikuje rozmiar i SHA-256, zapisuje ją w IndexedDB
i po restarcie uruchamia z shella (iframe z dostępem do kamery).
Ciężkie assety (OpenCV, WASM, model AI u2netp — ok. 26 MB) zostają w APK
i paczka ładuje je względnie z `/assets/`, więc aktualizacja jest lekka.
Biblioteka skanów (IndexedDB) zostaje bez zmian. Uszkodzona paczka albo
nieudany start = automatyczny powrót do wersji wbudowanej.

Manifest: https://orzeszekswin.github.io/skaner-3d/manifest.json

Od 7.9.0 bez guzika: po włączeniu aplikacja sama sprawdza, pobiera
i instaluje nową wersję (cicho, gdy jest aktualna albo nie ma sieci).
Paczka, która raz nie wystartowała, jest pomijana do następnej wersji,
żeby nie było pętli restartów.

## Budowanie

Wymaga JDK 17 i Android SDK build-tools (układ katalogów jak w `build.sh`:
`../jdk-17...`, `../sdk/`, `../debug.keystore`; ciężkie assety bierze
z `../app/assets/`).

```sh
python3 update/build-package.py   # dist/ paczka+manifest, build-assets/ shell+app+ciężkie
bash build.sh                     # APK w build/skaner-3d.apk
node test-update.js               # test całej ścieżki aktualizacji
```

Nowa wersja: podbij `APP_VERSION` w `app/assets/index.html`, zbuduj
paczkę, wgraj `skaner-v<wersja>.html` i `manifest.json` do repo.
Aplikacje u użytkowników zaktualizują się same po włączeniu —
nowy APK tylko, gdy zmienią się ciężkie assety albo kod Androida.

## Układ

- `app/assets/index.html` — źródło aplikacji (UI + logika)
- `app/assets/photo.js`, `app/assets/engine.js` — fotogrametria i silnik bryły
- `app/assets/update-logic.js` — aktualizator, walidacja paczki, IndexedDB
- `app/assets/shell.html` — szablon shella startowego APK
- `app/src/pl/mad3d/skaner/MainActivity.java` — WebView + mostek Androida
- `update/build-package.py` — budowa paczki, manifestu i assetów APK
- `manifest.json`, `skaner-v<wersja>.html` — hosting aktualizacji (GitHub Pages)

## Aktywacja i licencja

Od wersji 7.7.0 klucz aktywacji jest przypisany do numeru instalacji
kupującego, który aplikacja pokazuje na ekranie aktywacji
(`INST-XXXX-XXXX`). Kupujący wysyła ten numer właścicielowi, a klucz
jest podpisem ECDSA P-256 pod numer instalacji i tydzień ważności —
w aplikacji jest tylko klucz publiczny, więc klucza nie da się
wygenerować z kodu aplikacji, a klucz z innej instalacji nie zadziała.
Klucz kupującego jest ważny tylko od poniedziałku do niedzieli danego
tygodnia i co tydzień wymaga odnowienia. Klucz właściciela jest
bezterminowy, ale też przypisany do jego instalacji. Wcześniejsze
wspólne klucze z wersji 7.6.0 są unieważnione.

Generator kluczy i prywatny klucz podpisu są prywatne i nie trafiają
do repozytorium.

Licencja: `LICENSE.md` — © 2026 Łukasz / MaD3D, wszelkie prawa
zastrzeżone, zakaz kopiowania i rozpowszechniania bez pisemnej zgody
właściciela.
