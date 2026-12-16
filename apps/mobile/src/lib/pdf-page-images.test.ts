import { clearPageImages, loadPageImage, pageImage } from "./pdf-page-images";

const AUTH = { Authorization: "Bearer t" };

function ok() {
  return {
    ok: true,
    arrayBuffer: async () => new ArrayBuffer(8),
  } as unknown as Response;
}

let fetchMock: jest.Mock;

beforeEach(() => {
  clearPageImages();
  fetchMock = jest.fn(async () => ok());
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

test("a page image is fetched with its token, then kept", async () => {
  const image = await loadPageImage("https://api/pages/1/image?width=960", AUTH);

  expect(image).not.toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0]![1]).toEqual({ headers: AUTH });

  await loadPageImage("https://api/pages/1/image?width=960", AUTH);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(pageImage("https://api/pages/1/image?width=960")).toBe(image);
});

test("two pages wanting the same image fetch it once", async () => {
  // The reader asks for a page's base rung and its sharper one at the same
  // moment, and a screenful of pages arrives together -- the same stampede
  // the API hit, where a cache that only dedupes finished work does not
  // dedupe concurrent misses.
  const url = "https://api/pages/2/image?width=1280";
  const [first, second] = await Promise.all([loadPageImage(url, AUTH), loadPageImage(url, AUTH)]);

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(first).toBe(second);
});

test("the oldest images are let go, the ones in use are not", async () => {
  for (let page = 1; page <= 14; page += 1) {
    await loadPageImage(`https://api/pages/${page}/image?width=640`, AUTH);
  }

  // Twelve kept: the first two are gone, the last is still there.
  expect(pageImage("https://api/pages/1/image?width=640")).toBeNull();
  expect(pageImage("https://api/pages/2/image?width=640")).toBeNull();
  expect(pageImage("https://api/pages/3/image?width=640")).not.toBeNull();
  expect(pageImage("https://api/pages/14/image?width=640")).not.toBeNull();
});

test("looking at a page again keeps it from being the one evicted", async () => {
  await loadPageImage("https://api/pages/1/image?width=640", AUTH);
  for (let page = 2; page <= 12; page += 1) {
    await loadPageImage(`https://api/pages/${page}/image?width=640`, AUTH);
  }
  // Page 1 is the oldest -- unless it is read again first.
  expect(pageImage("https://api/pages/1/image?width=640")).not.toBeNull();
  await loadPageImage("https://api/pages/13/image?width=640", AUTH);

  expect(pageImage("https://api/pages/1/image?width=640")).not.toBeNull();
  expect(pageImage("https://api/pages/2/image?width=640")).toBeNull();
});

test("a page that will not load is not remembered as broken", async () => {
  fetchMock.mockImplementationOnce(async () => ({ ok: false }) as Response);
  const url = "https://api/pages/5/image?width=960";

  expect(await loadPageImage(url, AUTH)).toBeNull();
  expect(pageImage(url)).toBeNull();

  // Scrolling back to it tries again, which is what somebody on a flaky
  // connection wants.
  expect(await loadPageImage(url, AUTH)).not.toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("a network error is a null, not a crash", async () => {
  fetchMock.mockImplementationOnce(async () => {
    throw new Error("offline");
  });

  await expect(loadPageImage("https://api/pages/6/image?width=960", AUTH)).resolves.toBeNull();
});
