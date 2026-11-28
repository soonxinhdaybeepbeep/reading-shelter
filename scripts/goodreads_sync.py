"""Keep data/books.json in step with Audrey's Goodreads shelves and download covers.

Runs in GitHub Actions every 6 hours. Standard library only.

Shelf sources, tried in order for each shelf:
  1. The RSS feed (needs GOODREADS_RSS_KEY if Goodreads asks for one).
  2. The public shelf page on goodreads.com.
  3. Whatever is already in data/books.json (seeded from the CSV export).
A shelf is only replaced when a live source returns at least one book.
"""
import html, json, os, re, sys, time, urllib.request, urllib.parse
import xml.etree.ElementTree as ET

USER_ID = os.environ.get("GOODREADS_USER_ID", "202637799")
RSS_KEY = os.environ.get("GOODREADS_RSS_KEY", "")
SHELVES = ["currently-reading", "to-read", "read"]
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "books.json")
COVERS = os.path.join(ROOT, "covers")
UA = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9"}


def get(url, timeout=30):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def text(el, tag):
    if el is None:
        return ""
    return (el.findtext(tag) or "").strip()


def short_title(t):
    return re.sub(r"\s*\([^()]*#\d[^()]*\)$", "", t).strip()


def from_rss(shelf):
    books, page = [], 1
    while page <= 30:
        url = f"https://www.goodreads.com/review/list_rss/{USER_ID}?shelf={shelf}&page={page}" + (f"&key={RSS_KEY}" if RSS_KEY else "")
        items = ET.fromstring(get(url)).findall("./channel/item")
        if not items:
            break
        for it in items:
            gid = text(it, "book_id")
            books.append({
                "id": f"gr-{gid}", "gr_id": gid, "title": short_title(text(it, "title")),
                "author": text(it, "author_name"), "isbn": text(it, "isbn"), "shelf": shelf,
                "rating": text(it, "user_rating"), "read_at": text(it, "user_read_at"),
                "added_at": text(it, "user_date_added"), "year": text(it, "book_published"),
                "pages": text(it.find("book"), "num_pages"),
                "gr_cover": text(it, "book_large_image_url") or text(it, "book_image_url"),
            })
        page += 1
        time.sleep(1)
    return books


def from_html(shelf):
    books, page = [], 1
    while page <= 20:
        url = f"https://www.goodreads.com/review/list/{USER_ID}?shelf={shelf}&per_page=100&page={page}&print=true"
        doc = get(url).decode("utf-8", "replace")
        rows = re.findall(r'<tr[^>]+class="bookalike review"[^>]*>(.*?)</tr>', doc, re.S)
        if not rows:
            if page == 1:
                hint = "sign-in page" if "sign_in" in doc or "Sign in" in doc[:20000] else "no book rows"
                print(f"{shelf} via page: {hint} ({len(doc)} chars)", file=sys.stderr)
            break
        for row in rows:
            m = re.search(r'href="/book/show/(\d+)[^"]*"[^>]*title="([^"]*)"', row) or re.search(r'href="/book/show/(\d+)[^"]*"[^>]*>\s*([^<]+)', row)
            if not m:
                continue
            gid, title = m.group(1), html.unescape(m.group(2)).strip()
            a = re.search(r'field author.*?<a[^>]*>([^<]+)</a>', row, re.S)
            author = html.unescape(a.group(1)).strip() if a else ""
            if "," in author:  # "Last, First"
                last, first = [x.strip() for x in author.split(",", 1)]
                author = f"{first} {last}"
            isbn = re.search(r'field isbn13.*?<div class="value">\s*([0-9X]{10,13})', row, re.S)
            img = re.search(r'<img[^>]+src="([^"]+)"', row)
            books.append({"id": f"gr-{gid}", "gr_id": gid, "title": short_title(title), "author": author,
                          "isbn": isbn.group(1) if isbn else "", "shelf": shelf,
                          "gr_cover": img.group(1) if img else ""})
        if len(rows) < 100:
            break
        page += 1
        time.sleep(1)
    return books


def image_ok(data, min_bytes=6000):
    return data and len(data) >= min_bytes and data[:3] in (b"\xff\xd8\xff", b"\x89PN", b"GIF", b"RIF")


def original(url):
    # Strip Goodreads size suffixes (._SY475_, ._SX98_ ...) to get the full upload.
    return re.sub(r"\._[A-Z0-9_,]+_(?=\.(jpg|png))", "", url)


def isbn10(i):
    i = re.sub(r"[^0-9X]", "", str(i or "").upper())
    if len(i) == 10:
        return i
    if len(i) != 13 or not i.startswith("978"):
        return ""
    core = i[3:12]
    c = (11 - sum((10 - k) * int(core[k]) for k in range(9)) % 11) % 11
    return core + ("X" if c == 10 else str(c))


def best_cover(b):
    cands = []
    try:
        page = get(f"https://www.goodreads.com/book/show/{b['gr_id']}").decode("utf-8", "replace")
        found = re.findall(r'<meta[^>]+(?:property|name)="og:image"[^>]*content="([^"]+)"', page)
        found += re.findall(r'<meta[^>]+content="([^"]+)"[^>]*(?:property|name)="og:image"', page)
        found += [u.replace("\\u002F", "/") for u in re.findall(r'"imageUrl":"([^"]+)"', page)]
        found += re.findall(r'class="ResponsiveImage"[^>]+src="([^"]+)"', page)
        for u in found:
            u = html.unescape(u)
            if "nophoto" not in u and u.startswith("http"):
                cands.append(original(u))
        if not found:
            print(f"  book page {b['gr_id']}: no image tag ({len(page)} chars)", file=sys.stderr)
    except Exception as e:
        print(f"  book page {b['gr_id']}: {e}", file=sys.stderr)
    gr = b.get("gr_cover") or ""
    if gr and "nophoto" not in gr:
        cands += [original(gr), gr]
    if b.get("isbn"):
        cands.append(f"https://covers.openlibrary.org/b/isbn/{b['isbn']}-L.jpg?default=false")
    try:
        ol = json.loads(get("https://openlibrary.org/search.json?" + urllib.parse.urlencode({"title": b["title"], "author": b["author"], "limit": 5, "fields": "cover_i"})))
        cands += [f"https://covers.openlibrary.org/b/id/{d['cover_i']}-L.jpg" for d in ol.get("docs", []) if d.get("cover_i")][:2]
    except Exception:
        pass
    if b.get("isbn"):
        try:
            j = json.loads(get(f"https://www.googleapis.com/books/v1/volumes?q=isbn:{b['isbn']}&maxResults=1"))
            t = (j.get("items") or [{}])[0].get("volumeInfo", {}).get("imageLinks", {}).get("thumbnail")
            if t:
                cands.append(t.replace("http:", "https:").replace("&edge=curl", "") + "&fife=w800")
        except Exception:
            pass
        i10 = isbn10(b["isbn"])
        if i10:
            cands.append(f"https://images-na.ssl-images-amazon.com/images/P/{i10}.01.LZZZZZZZ.jpg")
    try:
        q = urllib.parse.quote(f'intitle:"{b["title"]}" inauthor:"{b["author"]}"')
        j = json.loads(get(f"https://www.googleapis.com/books/v1/volumes?q={q}&maxResults=1"))
        links = (j.get("items") or [{}])[0].get("volumeInfo", {}).get("imageLinks", {})
        for k in ("extraLarge", "large", "medium", "thumbnail"):
            if links.get(k):
                cands.append(links[k].replace("http:", "https:").replace("&edge=curl", "") + "&fife=w800")
                break
    except Exception:
        pass
    # Vietnamese editions: Tiki's shop search usually has them.
    try:
        j = json.loads(get("https://tiki.vn/api/v2/products?" + urllib.parse.urlencode({"q": f'{b["title"]} {b["author"]}', "limit": 5})))
        want = set(re.findall(r"\w+", b["title"].lower()))
        for prod in j.get("data", []):
            name = set(re.findall(r"\w+", (prod.get("name") or "").lower()))
            if want and len(want & name) >= max(1, int(len(want) * 0.7)) and prod.get("thumbnail_url"):
                cands.append(re.sub(r"/cache/\d+x\d+/", "/", prod["thumbnail_url"]))
                break
    except Exception as e:
        print(f"  tiki {b['title']}: {e}", file=sys.stderr)
    best = None
    for u in cands:
        try:
            data = get(u)
        except Exception:
            continue
        if image_ok(data) and (best is None or len(data) > len(best)):
            best = data
            if len(data) > 60000:
                break
    return best


def main():
    os.makedirs(COVERS, exist_ok=True)
    old, prev = {}, {}
    if os.path.exists(OUT):
        with open(OUT) as f:
            prev = json.load(f)
            old = {b["id"]: b for b in prev.get("books", [])}
    books, live = [], False
    for s in SHELVES:
        shelf = []
        for name, fn in (("rss", from_rss), ("page", from_html)):
            try:
                shelf = fn(s)
            except Exception as e:
                print(f"{s} via {name}: {e}", file=sys.stderr)
                shelf = []
            if shelf:
                print(f"{s}: {len(shelf)} books via {name}")
                live = True
                break
        if not shelf:
            shelf = [b for b in old.values() if b.get("shelf") == s]
            print(f"{s}: no live source, kept {len(shelf)} books from books.json")
        for b in shelf:  # keep fields the live source lacks (rating, dates from the CSV)
            for k, v in old.get(b["id"], {}).items():
                if not b.get(k):
                    b[k] = v
        books += shelf
    seen = set()
    books = [b for b in books if not (b["id"] in seen or seen.add(b["id"]))]
    for b in books:
        path = os.path.join(COVERS, f"{b['id']}.jpg")
        if not os.path.exists(path):
            data = best_cover(b)
            if data:
                with open(path, "wb") as f:
                    f.write(data)
                print(f"  cover: {b['title']}")
            else:
                print(f"  no cover found: {b['title']}")
            time.sleep(0.5)
        if os.path.exists(path):
            b["cover"] = f"covers/{b['id']}.jpg"
        b.pop("gr_cover", None)
    with open(OUT, "w") as f:
        stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        json.dump({"updated": stamp, "live_at": stamp if live else prev.get("live_at"),
                   "csv_at": prev.get("csv_at"), "user": USER_ID, "books": books}, f, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
