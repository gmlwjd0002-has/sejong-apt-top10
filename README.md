# 세종시 아파트 TOP 10

세종시 아파트 매매·전세·월세 실거래가 TOP 10과 동별 시세, 단지 정보, 생활 인프라, 주변 상권을 보여주는 대시보드입니다.

- `docs/`: 공개 화면과 데이터 (GitHub Pages)
- `server.py`: PC에서 실시간 데이터로 볼 때 쓰는 서버 (`python server.py`, http://localhost:8000)
- `build_static.py`: 공개용 데이터 파일 만들기
- `.github/workflows/update.yml`: 매일 오전 6시 데이터 자동 갱신

## API 키

공공데이터포털 키는 저장소에 올리지 않습니다.

- PC: `.env` 파일에 `DATA_GO_KR_KEY=키`
- 자동 갱신: 저장소 Settings > Secrets and variables > Actions 에 `DATA_GO_KR_KEY` 등록

## 자료

국토교통부 실거래가·건축물대장, 소상공인시장진흥공단 상가정보, © OpenStreetMap 기여자(ODbL). 참고용이며 법적 효력이 없습니다.
