"""Seed data/books.json from a Goodreads library export (My Books > Import and export > Export library).

Usage: python scripts/import_csv.py path/to/goodreads_library_export.csv
Keeps covers already downloaded. The scheduled sync then fills in missing covers.
"""
import csv, json, os, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "books.json")


def clean(v):
    return (v or "").strip().lstrip("=").strip('"')


def rows_to_books(rows):
    books = []
    for r in rows:
        gid = clean(r.get("Book Id"))
        if not gid:
            continue
        books.append({
            "id": f"gr-{gid}", "gr_id": gid,
            "title": clean(r.get("Title")), "author": clean(r.get("Author")),
            "isbn": clean(r.get("ISBN13")) or clean(r.get("ISBN")),
            "shelf": clean(r.get("Exclusive Shelf")) or "to-read",
            "rating": clean(r.get("My Rating")),
            "read_at": clean(r.get("Date Read")).replace("/", "-"),
            "added_at": clean(r.get("Date Added")).replace("/", "-"),
            "year": clean(r.get("Original Publication Year")) or clean(r.get("Year Published")),
            "pages": clean(r.get("Number of Pages")),
        })
    return books


def main(path):
    with open(path, encoding="utf-8-sig") as f:
        books = rows_to_books(csv.DictReader(f))
    for b in books:
        if os.path.exists(os.path.join(ROOT, "covers", f"{b['id']}.jpg")):
            b["cover"] = f"covers/{b['id']}.jpg"
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as f:
        stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        json.dump({"updated": stamp, "csv_at": stamp, "live_at": None, "books": books}, f, ensure_ascii=False, indent=1)
    print(f"{len(books)} books written")


if __name__ == "__main__":
    main(sys.argv[1])
