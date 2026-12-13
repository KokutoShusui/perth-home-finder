"""Diagnostics: SCSA school achievement files and ACARA URL columns."""
import io
import re

import pandas as pd
import requests

S = requests.Session()
S.headers.update({"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Accept-Language": "en-AU,en;q=0.9"})
for page in ["https://senior-secondary.scsa.wa.edu.au/certification/student-achievement-data-by-school", "https://www.scsa.wa.edu.au/publications/reports/statistical-reports/secondary-education-statistics/2025", "https://senior-secondary.scsa.wa.edu.au/certification/student-achievement-data-by-school/Year-12-Achievement-Data-Highlights_2025.PDF"]:
    r = S.get(page, timeout=60)
    print(page, r.status_code, len(r.text))
    links = sorted(set(re.findall(r'href="([^"]+\.(?:xlsx|xls|csv|pdf|PDF|XLSX))"', r.text)))
    for l in links:
        print("  ", l)
    years = sorted(set(re.findall(r"(20\d\d) Student Achievement Data", r.text)))
    print("  years mentioned:", years)
    for l in links:
        if re.search(r"xlsx?$", l, re.I):
            url = l if l.startswith("http") else "https://senior-secondary.scsa.wa.edu.au" + l
            x = S.get(url, timeout=120)
            print("XLSX", url, x.status_code, len(x.content))
            try:
                sh = pd.read_excel(io.BytesIO(x.content), sheet_name=None, header=None, nrows=15)
                for k, v in sh.items():
                    print(" sheet", k, v.shape)
                    print(v.head(12).to_string()[:2000])
            except Exception as e:  # noqa: BLE001
                print("  read error", e)
            break
