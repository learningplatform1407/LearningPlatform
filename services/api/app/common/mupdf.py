"""One lock for every piece of MuPDF work in this process.

PyMuPDF puts MuPDF into **single-threaded mode** the moment it is imported --
`mupdf.reinit_singlethreaded()`, pymupdf/__init__.py -- which turns MuPDF's
own locking off and means two threads must never be inside it at once.

That is not a theoretical risk here. These are sync endpoints, so FastAPI runs
them in a threadpool, and one screenful of a lecture PDF arrives as several
page-image requests at the same moment: without this, that is several threads
rendering through a library that has been told it is alone.

Rendering is CPU-bound and the GIL serialises most of it regardless, so
holding this costs little. **Never hold it across I/O** -- fetch the PDF's
bytes first, as app/ink/service.py does, or one slow download blocks every
reader in the process.
"""

import threading

mupdf_lock = threading.Lock()
