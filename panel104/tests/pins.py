import json,csv,pathlib,sys,hashlib
base=pathlib.Path(sys.argv[1])
t,m='Top_RF_Display','Mid_Core'
rows=list(csv.DictReader(open(base/'pins.csv',encoding='utf-8-sig')))
for board in (t,m):
    src=base/'production_HOLD'/board/'sch.json'
    print(board,hashlib.sha256(src.read_bytes()).hexdigest())
    comp=json.loads(src.read_text())['netlist']['components']
    mapping={}
    for r in rows:
        if r['board']!=board or r['ref'] not in (('U1','U2','SW1','SW2','J2','R6') if board==t else ('U1',)):continue
        if not r['SCH']:continue
        p=comp[r['uid']]['pinInfoMap'][r['pin']]
        assert p['net']==r['SCH']==r['PCB']==r['PAD_NET'],r
        mapping[r['ref'],p['name']]=r['SCH']
        print(r['ref'],r['pin'],p['name'],p['net'])
    if board==m:
        for i in range(12):assert mapping['U1',f'GP{20+i}']==f'LA_CH{i}'
        assert mapping['U1','GP41']=='RP_RDY'
    else:
        for i,n in enumerate('ESP_RDY ESP_SPI_CS TFT_DC TFT_RES ESP_SPI_SCK ESP_SPI_MOSI ESP_SPI_MISO KEY_SDA TFT_CS TFT_SCK TFT_MOSI'.split()):
            assert mapping['U1',f'IO{i}']==n
        for i,n in enumerate('ENC_A ENC_B ENC_SW KEY STAT_K'.split()):assert mapping['U2',f'P{i}']==n
print('PASS V4.4.1 panel pin audit')
