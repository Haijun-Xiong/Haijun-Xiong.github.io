# haijun-xiong.github.io
My blog

https://haijun-xiong.github.io/

## Preview on macOS

Double-click `tools/preview.command` to open the site on this Mac with Python 3.
Refresh the browser after saving edits. Press Control+C in Terminal to stop the preview.
When opening `index.html` directly, use **Load data/scholar.json** if the browser
blocks automatic access to local files.

## Scholar statistics

The weekly workflow updates only `data/scholar.json`. The homepage reads the
profile totals, animation starting values, yearly chart, publication counts and
statistics date from this file. The profile total is independent of the papers
listed on the homepage. Counts of zero are hidden.

When adding a publication, use its Scholar title or provide a `data-scholar-id`
matching the article's `citation_id`. Do not copy citation counts into HTML.
Manual edits to the JSON may be replaced by the next successful sync.
