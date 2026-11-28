"""Pull Audrey's Goodreads shelves from the public RSS feeds into data/books.json
and download the best cover we can find for each book into covers/.

Runs in GitHub Actions on a schedule. Standard library only.
"""
import json, os, re, sys, time, urllib.request, urllib.parse
import xml.etree.ElementTree as ET

USER_ID = os.environ.get("GOODREADS_USER_ID", "202637799")
# Goodreads now wants the RSS key from the "RSS" link at the bottom of a shelf page.
RSS_KEY = os.environ.get("GOODREADS_RSS_KEY", "")
SHELVES = ["currently-reading", "to-read", "read"]
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "books.json")
COVERS = os.path.join(ROOT, "covers")
UA = {"User-Agent": "Mozilla/5.0 (Reading Shelter app; personal shelf sync)"}


def get(url, timeout=30):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def text(el, tag):
    v = el.findtext(tag)
    return (v or "").strip()


def fetch_shelf(shelf):
    books, page = [], 1
    while page <= 30:
        url = f"https://www.goodreads.com/review/list_rss/{USER_ID}?shelf={shelf}&page={page}" + (f"&key={RSS_KEY}" if RSS_KEY else "")
        root = ET.fromstring(get(url))
        items = root.findall("./channel/item")
        if not items:
            break
        for it in items:
            gid = text(it, "book_id")
            books.append({
                "id": f"gr-{gid}",
                "gr_id": gid,
                "title": re.sub(r"\s*\(.*?#\d+.*?\)$", "", text(it, "title")),
                "full_title": text(it, "title"),
                "author": text(it, "author_name"),
                "isbn": text(it, "isbn"),
                "shelf": shelf,
                "rating": text(it, "user_rating"),
                "read_at": text(it, "user_read_at"),
                "added_at": text(it, "user_date_added"),
                "year": text(it, "book_published"),
                "pages": text(it.find("book"), "num_pages") if it.find("book") is not None else "",
                "gr_cover": text(it, "book_large_image_url") or text(it, "book_image_url"),
                "link": text(it, "link"),
            })
        page += 1
        time.sleep(1)
    return books


def image_ok(data, min_bytes=6000):
    # Placeholder "nophoto" images and 1x1 gifs are tiny.
    return data and len(data) >= min_bytes and data[:3] in (b"\xff\xd8\xff", b"\x89PN", b"GIF", b"RIF")


def best_cover(b):
    cands = []
    gr = b["gr_cover"]
    if gr and "nophoto" not in gr:
        # Strip the size suffix (._SY475_, ._SX98_ ...) to get the original upload.
        cands.append(re.sub(r"\._[A-Z0-9_,]+_(?=\.(jpg|png))", "", gr))
        cands.append(gr)
    if b["isbn"]:
        cands.append(f"https://covers.openlibrary.org/b/isbn/{b['isbn']}-L.jpg?default=false")
    q = urllib.parse.quote(f'intitle:"{b["title"]}" inauthor:"{b["author"]}"')
    try:
        j = json.loads(get(f"https://www.googleapis.com/books/v1/volumes?q={q}&maxResults=1"))
        links = (j.get("items") or [{}])[0].get("volumeInfo", {}).get("imageLinks", {})
        for k in ("extraLarge", "large", "medium", "thumbnail"):
            if links.get(k):
                cands.append(links[k].replace("http:", "https:").replace("&edge=curl", "").replace("zoom=1", "zoom=0"))
                break
    except Exception:
        pass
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
    old = {}
    if os.path.exists(OUT):
        with open(OUT) as f:
            old = {b["id"]: b for b in json.load(f).get("books", [])}
    books = []
    for s in SHELVES:
        try:
            shelf = fetch_shelf(s)
        except Exception as e:
            print(f"shelf {s} failed: {e}", file=sys.stderr)
            shelf = [b for b in old.values() if b.get("shelf") == s]
        print(f"{s}: {len(shelf)} books")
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
        if os.path.exists(path):
            b["cover"] = f"covers/{b['id']}.jpg"
        b.pop("gr_cover", None)
    with open(OUT, "w") as f:
        json.dump({"updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "user": USER_ID, "books": books}, f, ensure_ascii=False, indent=1)
    if not books:
        print("No books found. Is the Goodreads profile public?", file=sys.stderr)


if __name__ == "__main__":
    main()
