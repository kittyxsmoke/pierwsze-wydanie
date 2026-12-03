(function pierwszeWydanie() {
    const spicetify = globalThis.Spicetify;
    const history = spicetify?.Platform?.History;
    if (!history || !spicetify.LocalStorage || !document.body) {
        setTimeout(pierwszeWydanie, 300);
        return;
    }

    const musicBrainz = "https://musicbrainz.org";
    const genius = "https://genius.com";
    const albumCoverLimit = 100;
    const label = document.createElement("div");
    label.lang = "pl";
    label.setAttribute("role", "status");
    label.style.cssText = "margin-top:6px;font-size:0.875rem;line-height:1.4;color:inherit";
    const cache = new Map();
    const enabledKey = "pierwsze-wydanie:enabled";
    let enabled = spicetify.LocalStorage.get(enabledKey) !== "false";
    let enabledSession = new AbortController();
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.lang = "pl";
    toggle.setAttribute("role", "switch");
    toggle.style.cssText = "display:inline-flex;align-items:center;gap:6px;flex:none;" +
        "background:transparent;color:inherit;font:inherit;border:0;padding:2px;" +
        "margin-inline-start:8px;cursor:pointer";
    const toggleTrack = document.createElement("span");
    toggleTrack.setAttribute("aria-hidden", "true");
    toggleTrack.style.cssText = "display:inline-flex;align-items:center;width:34px;height:20px;" +
        "box-sizing:border-box;padding:3px;border-radius:999px";
    const toggleThumb = document.createElement("span");
    toggleThumb.style.cssText = "width:14px;height:14px;border-radius:50%;background:#fff";
    toggleTrack.append(toggleThumb);
    toggle.append(toggleTrack, "Pierwsze wydanie");
    let requestQueue = Promise.resolve();
    let nextRequestAt = 0;
    let refreshTimer;
    let visibleKey;
    let coverDialog;
    const artistGalleryButton = document.createElement("button");
    artistGalleryButton.type = "button";
    artistGalleryButton.lang = "pl";
    artistGalleryButton.textContent = "Zdjęcia artysty";
    artistGalleryButton.style.cssText = "background:transparent;color:inherit;font:inherit;" +
        "border:1px solid currentColor;border-radius:999px;padding:4px 12px;" +
        "margin-block-start:8px;align-self:flex-start;cursor:pointer";

    function normalize(value) {
        return value.normalize("NFKC").toLowerCase()
            .replace(/[’‘]/g, "'").replace(/[‐‑–—]/g, "-")
            .replace(/\s+/g, " ").trim();
    }

    function originalTitle(title) {
        const anniversary = "\\d+(?:st|nd|rd|th)\\s+anniversary" +
            "(?:\\s+(?:super\\s+)?deluxe)?(?:\\s+(?:edition|remaster(?:ed)?))?";
        const edition = "(?:\\d{4}\\s+)?remaster(?:ed)?(?:\\s+\\d{4})?|deluxe(?:\\s+edition)?|" +
            anniversary;
        const suffix = new RegExp(
            "\\s*(?:\\(\\s*(?:" + edition + ")\\s*\\)|\\[\\s*(?:" + edition +
            ")\\s*\\]|\\s+[-–—]\\s+(?:" + edition + ")|\\s+" + anniversary + ")$", "i"
        );
        return title.replace(suffix, "").trim() || title;
    }

    function quote(value) {
        return '"' + value.replace(/["\\]/g, "\\$&") + '"';
    }

    function selectGroup(groups, title, artist, type) {
        const matches = groups.filter(group =>
            ["Album", "EP", "Single"].includes(group["primary-type"]) &&
            (!type || type === group["primary-type"]) &&
            typeof group.title === "string" &&
            normalize(group.title) === normalize(title) &&
            group["artist-credit"]?.some(credit =>
                [credit.name, credit.artist?.name].some(name =>
                    typeof name === "string" && normalize(name) === normalize(artist)))
        );
        if (matches.length !== 1) return null;
        const group = matches[0];
        const date = group["first-release-date"];
        if (!/^\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/.test(date ?? "")) {
            return null;
        }
        if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(group.id)) return null;
        // Oficjalny kanał zespołu datuje 50. rocznicę na 12 marca 2017 r.
        if (group.id === "5cbd9d7b-597a-3c5e-bfd1-c2b364215560" &&
            (date === "1967" || date === "1967-03")) {
            return {
                groupId: group.id,
                date: "1967-03-12",
                link: "https://www.youtube.com/watch?v=Xhbyj8pqUao",
                source: "Oficjalny kanał zespołu"
            };
        }
        return { groupId: group.id, date, link: musicBrainz + "/release-group/" + group.id };
    }

    function lookup(title, artist, type, signal, onRetry) {
        const query = "releasegroup:" + quote(title) + " AND artist:" + quote(artist);
        const url = new URL("/ws/2/release-group", musicBrainz);
        url.search = new URLSearchParams({ query, fmt: "json", limit: "100" });
        const attemptRequest = (attempt, delay = 0) => {
            const request = requestQueue.then(async () => {
                signal.throwIfAborted();
                if (nextRequestAt - Date.now() > 10000) {
                    throw new Error("MusicBrainz requested a longer retry delay");
                }
                await new Promise(resolve =>
                    setTimeout(resolve, Math.max(delay, nextRequestAt - Date.now())));
                signal.throwIfAborted();
                nextRequestAt = Date.now() + 1100;
                const response = await fetch(url, {
                    credentials: "omit",
                    signal: AbortSignal.any([signal, AbortSignal.timeout(6000)])
                });
                const throttled = response.status === 403 &&
                    /throttl|rate.limit|too many requests/i.test(await response.text());
                if (throttled || [408, 425, 429, 500, 502, 503, 504].includes(response.status)) {
                    const retryAfter = response.headers.get("Retry-After");
                    const retryDelay = /^\d+$/.test(retryAfter ?? "")
                        ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
                    nextRequestAt = Math.max(nextRequestAt, Date.now() + Math.max(1200, retryDelay || 0));
                    const error = new Error("MusicBrainz HTTP " + response.status);
                    error.retryable = true;
                    throw error;
                }
                if (!response.ok) throw new Error("MusicBrainz HTTP " + response.status);
                const data = await response.json();
                if (!Array.isArray(data["release-groups"])) throw new Error("MusicBrainz response");
                if (data.count > data["release-groups"].length) return null;
                return selectGroup(data["release-groups"], title, artist, type);
            });
            requestQueue = request.catch(() => {});
            return request.catch(error => {
                if (attempt < 6 && !signal.aborted && nextRequestAt - Date.now() <= 10000 &&
                    (error.retryable || error.name === "TypeError" || error.name === "TimeoutError")) {
                    onRetry?.(attempt + 1);
                    return attemptRequest(attempt + 1, Math.min(5000, 1200 * attempt));
                }
                throw error;
            });
        };
        return attemptRequest(1);
    }

    async function geniusRequest(path, params, signal) {
        const url = new URL("/api/" + path, genius);
        url.search = new URLSearchParams(params);
        const response = await fetch(url, {
            credentials: "omit",
            signal: AbortSignal.any([signal, AbortSignal.timeout(8000)])
        });
        if (!response.ok) throw new Error("Genius HTTP " + response.status);
        const data = await response.json();
        if (!data.response) throw new Error("Invalid Genius response");
        return data.response;
    }

    async function geniusCovers(title, artist, signal) {
        const baseTitle = normalize(originalTitle(title));
        const result = await geniusRequest("search/album", {
            q: originalTitle(title) + " " + artist, per_page: "20"
        }, signal);
        if (!Array.isArray(result.sections)) throw new Error("Invalid Genius album search");
        const editions = new Map();
        for (const section of result.sections) {
            for (const { result: album } of section.hits ?? []) {
                if (!Number.isSafeInteger(album?.id) || typeof album.name !== "string" ||
                    normalize(originalTitle(album.name)) !== baseTitle) continue;
                const credited = [album.artist?.name, album.primary_artist?.name, album.artist_names];
                if (!credited.some(name => typeof name === "string" && normalize(name) === normalize(artist))) {
                    continue;
                }
                editions.set(album.id, album);
            }
        }
        const matches = [...editions.values()].slice(0, 4);
        const variants = await Promise.allSettled(matches.map(album =>
            geniusRequest("cover_arts", { album_id: album.id, text_format: "plain" }, signal)));
        const covers = new Map();
        for (const [index, album] of matches.entries()) {
            const response = variants[index];
            const artwork = response.status === "fulfilled" ? response.value.cover_arts : [];
            for (const candidate of [album.cover_art_url, ...(artwork ?? []).map(cover => cover.image_url)]) {
                let url;
                try { url = new URL(candidate); } catch { continue; }
                if (url.origin !== "https://images.genius.com") continue;
                const imageKey = url.pathname.replace(/\.\d+x\d+x\d+(?=\.[^.]+$)/, "");
                if (!covers.has(imageKey)) {
                    covers.set(imageKey, {
                        url: url.href, name: album.name, medium: "brak danych o nośniku",
                        source: /^https:\/\/genius\.com\/albums\//.test(album.url ?? "") ? album.url : undefined
                    });
                }
            }
        }
        return {
            covers: [...covers.values()].slice(0, albumCoverLimit),
            incomplete: variants.some(response => response.status === "rejected")
        };
    }

    function releaseMedium(release) {
        const formats = new Set();
        for (const medium of release?.media ?? []) {
            const format = medium.format;
            if (!format || /^unknown|^\[?none\]?$/i.test(format)) continue;
            if (/vinyl/i.test(format)) formats.add("winyl");
            else if (/cassette/i.test(format)) formats.add("kaseta");
            else if (format === "Digital Media") formats.add("wydanie cyfrowe");
            else if (/^DVD(?:-Video)?$/i.test(format)) formats.add("DVD");
            else if (format === "Other") formats.add("inny nośnik");
            else formats.add(format);
        }
        return [...formats].join(" + ") || "brak danych o nośniku";
    }

    function coverEditions(groupId, signal) {
        const request = requestQueue.then(async () => {
            signal.throwIfAborted();
            if (nextRequestAt - Date.now() > 10000) return [];
            await new Promise(resolve => setTimeout(resolve, Math.max(0, nextRequestAt - Date.now())));
            signal.throwIfAborted();
            nextRequestAt = Date.now() + 1100;
            const url = new URL("/ws/2/release", musicBrainz);
            url.search = new URLSearchParams({ "release-group": groupId, inc: "media", fmt: "json", limit: "100" });
            const response = await fetch(url, {
                credentials: "omit", signal: AbortSignal.any([signal, AbortSignal.timeout(6000)])
            });
            if (!response.ok) return [];
            const { releases } = await response.json();
            return (releases ?? []).filter(release =>
                /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(release.id ?? ""));
        });
        requestQueue = request.catch(() => {});
        return request;
    }

    async function archiveCovers(title, artist, albumId, signal) {
        const groupId = (await getAlbumDate(title, artist, albumId, signal))?.groupId;
        signal.throwIfAborted();
        if (!groupId) return [];
        const api = "https://coverartarchive.org/release-group/" + groupId;
        const [editions, archive] = await Promise.all([
            coverEditions(groupId, signal).catch(() => []),
            fetch(api, {
                credentials: "omit", signal: AbortSignal.any([signal, AbortSignal.timeout(6500)])
            }).then(response => response.ok ? response.json() : { missing: response.status === 404 }).catch(() => ({}))
        ]);
        signal.throwIfAborted();
        const sourceId = /^https?:\/\/musicbrainz\.org\/release\/([\da-f-]{36})\/?$/i.exec(archive.release)?.[1];
        const sourceEdition = editions.find(edition => edition.id === sourceId);
        const groupSource = musicBrainz + "/release-group/" + groupId;
        const artwork = [];
        for (const image of (archive.images ?? []).slice(0, 12)) {
            if (!sourceId || !/^\d+$/.test(image.id ?? "")) continue;
            // Obraz i metadane wydania łączy identyfikator z odpowiedzi Cover Art Archive.
            const base = "https://coverartarchive.org/release/" + sourceId + "/" + image.id;
            const thumb = image.thumbnails?.["500"] ?? image.thumbnails?.large;
            const preview = typeof thumb === "string" &&
                /^https?:\/\/(?:archive\.org|(?:[\w-]+\.)*archive\.org|coverartarchive\.org)\//i.test(thumb)
                ? thumb.replace(/^http:/, "https:") : base;
            artwork.push({
                url: preview, full: base, name: title,
                medium: releaseMedium(sourceEdition), source: musicBrainz + "/release/" + sourceId
            });
        }
        for (const edition of editions) {
            const medium = releaseMedium(edition);
            if (!edition["cover-art-archive"]?.front || edition.id === sourceId) continue;
            const base = "https://coverartarchive.org/release/" + edition.id + "/front";
            artwork.push({
                url: base + "-500", full: base, name: edition.title ?? title,
                medium, source: musicBrainz + "/release/" + edition.id
            });
            if (artwork.length >= albumCoverLimit) break;
        }
        if (!artwork.length && !archive.missing) {
            artwork.push({ url: api + "/front-500", full: api + "/front", name: title,
                medium: "brak danych o nośniku", source: groupSource });
        }
        return artwork;
    }

    function bundledArtistPhotos(spotifyId) {
        if (spotifyId !== "3RNrq3jvMZxD9ZyoOZbQOD") return [];
        // Direct file references also work when the metadata API is rate-limited.
        return [
            { number: 5, directory: "b/ba" },
            { number: 11, directory: "a/a9" },
            { number: 12, directory: "2/2f" }
        ].map(({ number, directory }) => {
            const file = "Korn_Rock_Im_Park_2016_(" + number + "_von_14).jpg";
            const relativePath = directory + "/" + file;
            return {
                url: "https://thumb.wikimedia.org/wikipedia/commons/thumb/" + relativePath + "/960px-" + file,
                full: "https://upload.wikimedia.org/wikipedia/commons/" + relativePath,
                source: "https://commons.wikimedia.org/wiki/File:" + file,
                caption: "Korn na Rock im Park, 3 czerwca 2016 · © pitpony.photography / CC BY-SA 3.0"
            };
        });
    }

    async function artistPhotos(artist, spotifyId, signal) {
        async function wiki(host, params) {
            const url = new URL("/w/api.php", host);
            url.search = new URLSearchParams({ ...params, format: "json", origin: "*" });
            const request = () => fetch(url, {
                credentials: "omit",
                signal: AbortSignal.any([signal, AbortSignal.timeout(8000)])
            });
            let response = await request();
            if ([429, 503].includes(response.status)) {
                const retryAfter = response.headers.get("Retry-After");
                const delay = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 :
                    retryAfter ? Date.parse(retryAfter) - Date.now() : 1800;
                if (Number.isFinite(delay) && delay <= 6000) {
                    await new Promise(resolve => setTimeout(resolve, Math.max(delay, 1000)));
                    signal.throwIfAborted();
                    response = await request();
                }
            }
            if (!response.ok) throw new Error("Wikimedia HTTP " + response.status);
            const data = await response.json();
            if (data.error) throw new Error("Wikimedia API error");
            return data;
        }

        const wikidata = "https://www.wikidata.org";
        const commons = "https://commons.wikimedia.org";
        const byId = await wiki(wikidata, {
            action: "query", list: "search", srnamespace: "0", srlimit: "5",
            srsearch: "haswbstatement:P1902=" + spotifyId
        });
        const identifiers = (byId.query?.search ?? []).map(match => ({ id: match.title }));
        const search = identifiers.length ? identifiers : (await wiki(wikidata, {
            action: "wbsearchentities", search: artist, language: "en", limit: "12"
        })).search ?? [];
        const candidates = search.filter(match => /^Q\d+$/.test(match.id));
        if (!candidates.length) return [];
        const data = await wiki(wikidata, {
            action: "wbgetentities", ids: candidates.map(match => match.id).join("|"),
            props: "claims|sitelinks"
        });
        const claims = (entity, property) => (entity?.claims?.[property] ?? [])
            .filter(claim => claim.rank !== "deprecated")
            .map(claim => claim.mainsnak?.datavalue?.value).filter(value => typeof value === "string");
        const entities = data.entities ?? {};
        const exact = candidates.filter(match => claims(entities[match.id], "P1902").includes(spotifyId));
        const byName = candidates.filter(match =>
            [match.label, match.match?.text].some(name =>
                typeof name === "string" && normalize(name) === normalize(artist)) &&
            /musician|singer|rapper|composer|vocalist|band|musical|recording artist|producer|guitarist|pianist|duo|DJ\b/i
                .test(match.description ?? "") &&
            !claims(entities[match.id], "P1902").length);
        const matched = exact.length ? exact : byName;
        if (matched.length !== 1) return [];
        const entity = entities[matched[0].id];
        const categoryLink = entity?.sitelinks?.commonswiki?.title;
        const category = categoryLink?.startsWith("Category:") ? categoryLink :
            claims(entity, "P373").map(name => "Category:" + name)[0];
        const files = claims(entity, "P18").slice(0, 5).map(name => "File:" + name);
        const options = { action: "query", prop: "imageinfo", iiprop: "url|mime", iiurlwidth: "960" };
        const requests = [];
        if (files.length) requests.push(wiki(commons, { ...options, titles: files.join("|") }));
        if (category) requests.push(wiki(commons, {
            ...options, generator: "categorymembers", gcmtitle: category,
            gcmtype: "file", gcmlimit: "24"
        }));
        const results = await Promise.allSettled(requests);
        if (results.length && results.every(result => result.status === "rejected")) throw results[0].reason;
        const photos = new Map();
        for (const result of results) {
            if (result.status !== "fulfilled") continue;
            for (const page of Object.values(result.value.query?.pages ?? {})) {
                const image = page.imageinfo?.[0];
                if (!/^image\/(?:jpeg|png|webp)$/.test(image?.mime ?? "") ||
                    !image.url?.startsWith("https://upload.wikimedia.org/") ||
                    !image.descriptionurl?.startsWith("https://commons.wikimedia.org/")) continue;
                photos.set(image.url, {
                    url: /^https:\/\/(?:upload|thumb)\.wikimedia\.org\//.test(image.thumburl ?? "")
                        ? image.thumburl : image.url,
                    full: image.url,
                    source: image.descriptionurl,
                    caption: page.title.replace(/^File:/, "")
                });
            }
        }
        return [...photos.values()].slice(0, 24);
    }

    async function spotifyArtistPhotos(artistId) {
        const graph = spicetify.GraphQL;
        const query = graph?.Definitions?.queryArtistOverview;
        if (!query || !graph.Request) return [];
        const response = await graph.Request(query, { uri: "spotify:artist:" + artistId, locale: null });
        const visuals = response.data?.artistUnion?.visuals;
        const gallery = (visuals?.gallery?.items ?? []).map(item => item.sources);
        const images = [visuals?.avatarImage?.sources, ...gallery].flatMap(sources => {
            const spotifyImages = (sources ?? []).filter(image =>
                /^https:\/\/(?:i\.scdn\.co|image-cdn-ak\.spotifycdn\.com)\//i.test(image.url ?? ""));
            if (!spotifyImages.length) return [];
            const ordered = spotifyImages.sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
            const full = ordered.at(-1).url;
            return [{ url: ordered.find(image => image.width >= 500)?.url ?? full, full }];
        });
        return images.slice(0, 24);
    }

    function openGallery(button, title, { artist, albumId, spotifyArtistId, about }) {
        coverDialog?.close();
        const isArtist = Boolean(spotifyArtistId);
        const dialog = document.createElement(about ? "section" : "dialog");
        const original = about?.querySelector(".tVKPr4Sk5YIH75UH7_iJ");
        const originalDisplay = original?.style.display;
        const controller = new AbortController();
        const { signal } = controller;
        const items = [];
        const preloaded = new Map();
        let preloadFrame;
        const seen = new Set();
        let current = -1;
        let albumSource;
        let zoom = 1;
        let panX = 0, panY = 0;
        let drag;
        coverDialog = dialog;
        dialog.lang = "pl";
        dialog.className = "pw-gallery" + (isArtist ? "" : " pw-album");
        dialog.setAttribute("aria-label", (isArtist ? "Zdjęcia · " : "Okładki · ") + title);
        const style = document.createElement("style");
        style.textContent = `
            dialog.pw-gallery {box-sizing:border-box;width:min(890px,94vw);max-width:94vw;max-height:92vh;
                margin:auto;padding:0;border:0;border-radius:10px;background:#171717;color:#fff;overflow:auto}
            dialog.pw-gallery::backdrop {background:rgb(0 0 0 / 72%)}
            section.pw-gallery {background:#171717;color:white}
            dialog.pw-gallery[open] {position:fixed;inset:0}
            .pw-gallery .pw-stage {position:relative;background:#050505;height:min(60vh,570px)}
            .pw-gallery .pw-viewport {width:100%;height:100%;overflow:auto;overscroll-behavior:contain}
            .pw-gallery img {display:block;max-width:none;object-fit:contain;user-select:none;cursor:zoom-in}
            .pw-gallery .pw-round {display:grid;place-items:center;position:absolute;z-index:1;
                width:42px;height:42px;padding:0;border:0;border-radius:50%;background:#0009;
                color:white;font:normal 32px/1 system-ui;cursor:pointer}
            .pw-gallery .pw-round:hover {background:#383838}
            .pw-gallery .pw-round:focus-visible {outline:2px solid white;outline-offset:2px}
            .pw-gallery .pw-close {right:10px;top:10px;font-size:26px}
            .pw-gallery .pw-prev,.pw-gallery .pw-next {top:50%;transform:translateY(-50%)}
            .pw-gallery .pw-prev {left:12px} .pw-gallery .pw-next {right:12px}
            .pw-gallery .pw-info {display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,2fr);
                gap:12px 24px;padding:20px 24px;align-items:start}
            .pw-gallery .pw-info h2,.pw-gallery .pw-info p {margin:0;overflow-wrap:anywhere}
            .pw-gallery .pw-info h2 {font:inherit;font-weight:700;font-size:1.15rem}
            .pw-gallery .pw-info small,.pw-gallery .pw-note {color:#bdbdbd;font-size:.84rem}
            .pw-gallery .pw-meta {display:grid;gap:4px} .pw-gallery .pw-meta a {color:inherit;text-decoration:underline}
            .pw-gallery [hidden] {display:none!important}
            dialog.pw-album {width:min(1100px,94vw)}
            dialog.pw-album[open] {display:grid;grid-template-columns:minmax(0,2fr) minmax(240px,1fr)}
            .pw-album .pw-stage {height:min(75vh,720px)}
            .pw-album .pw-info {display:flex;flex-direction:column;gap:18px;padding:24px}
            .pw-gallery .pw-viewport {overflow:hidden;touch-action:none}
            .pw-gallery img {transition:transform 240ms cubic-bezier(.2,.7,.2,1);will-change:transform}
            @media(max-width:650px){dialog.pw-album[open]{grid-template-columns:1fr}.pw-album .pw-stage{height:52vh}}
            @media(prefers-reduced-motion:reduce){.pw-gallery img{transition:none}}
            @media(max-width:520px){.pw-gallery .pw-info{grid-template-columns:1fr;padding:14px}}
        `;
        function element(tag, parent, className = "") {
            const node = document.createElement(tag);
            node.className = className;
            parent.append(node);
            return node;
        }
        dialog.append(style);
        const stage = element("div", dialog, "pw-stage");
        const viewport = element("div", stage, "pw-viewport");
        const image = element("img", viewport);
        image.hidden = true;
        image.referrerPolicy = "no-referrer";
        function control(icon, label, name, action) {
            const node = element("button", stage, "pw-round pw-" + name);
            node.type = "button";
            node.textContent = icon;
            node.title = label;
            node.setAttribute("aria-label", label);
            node.addEventListener("click", action);
            return node;
        }
        const close = control("×", "Zamknij galerię", "close", () => dialog.close());
        close.hidden = Boolean(about);
        const prev = control("‹", "Poprzednie zdjęcie", "prev", () => select(current - 1));
        const next = control("›", "Następne zdjęcie", "next", () => select(current + 1));
        const info = element("div", dialog, "pw-info");
        const identity = element("div", info);
        element("h2", identity).textContent = title;
        const counter = element("small", identity);
        counter.setAttribute("aria-live", "polite");
        const meta = element("div", info, "pw-meta");
        const caption = element("p", meta);
        const medium = element("p", meta);
        const dateField = element("p", meta);
        dateField.hidden = isArtist;
        dateField.textContent = "Data wydania: sprawdzanie…";
        const credit = element("a", meta);
        credit.target = "_blank";
        credit.rel = "noopener noreferrer";
        credit.hidden = true;
        const note = element("p", meta, "pw-note");
        note.setAttribute("role", "status");
        note.textContent = isArtist ? "Wczytywanie zdjęć…" : "Wczytywanie okładek wydań…";
        function preloadNearby() {
            preloadFrame = undefined;
            const nearby = [current + 1, current - 1, current + 2, current - 2, current + 3]
                .map(index => items[index]?.url).filter(Boolean);
            nearby.push(items[current]?.url);
            for (const url of preloaded.keys()) {
                if (!nearby.includes(url)) preloaded.delete(url);
            }
            for (const url of nearby) {
                if (!url || url === items[current]?.url || preloaded.has(url)) continue;
                const preview = new Image();
                preview.referrerPolicy = "no-referrer";
                preview.fetchPriority = "low";
                preloaded.set(url, preview);
                preview.src = url;
                preview.decode().catch(() => {});
            }
        }
        function navigation() {
            prev.hidden = current <= 0;
            next.hidden = current < 0 || current >= items.length - 1;
            counter.textContent = current < 0 ? "" : (current + 1) + " / " + items.length;
            if (current >= 0 && preloadFrame === undefined) {
                preloadFrame = requestAnimationFrame(preloadNearby);
            }
        }
        function positionImage() {
            const maxX = viewport.clientWidth * (zoom - 1) / 2;
            const maxY = viewport.clientHeight * (zoom - 1) / 2;
            panX = Math.max(-maxX, Math.min(maxX, panX));
            panY = Math.max(-maxY, Math.min(maxY, panY));
            image.style.transform = "translate(" + panX + "px," + panY + "px) scale(" + zoom + ")";
        }
        function setZoom(value, point) {
            const previousZoom = zoom;
            zoom = Math.min(3, Math.max(1, value));
            const item = items[current];
            if (!item) return;
            image.style.width = image.style.height = "100%";
            image.style.cursor = zoom === 1 ? "zoom-in" : "grab";
            if (point) {
                const bounds = viewport.getBoundingClientRect();
                const ratio = zoom / previousZoom;
                panX = panX * ratio + (point.clientX - bounds.left - bounds.width / 2) * (1 - ratio);
                panY = panY * ratio + (point.clientY - bounds.top - bounds.height / 2) * (1 - ratio);
            }
            positionImage();
            const src = zoom > 1 && item.full ? item.full : item.url;
            if (src !== image.getAttribute("src")) image.src = src;
            if (zoom === 1) viewport.scrollTo(0, 0);
        }
        function select(index) {
            const item = items[index];
            if (!item) return;
            const direction = index - current;
            current = index;
            image.hidden = false;
            image.alt = item.caption;
            caption.textContent = item.caption;
            medium.hidden = isArtist;
            medium.textContent = isArtist ? "" : "Nośnik: " + (item.medium || "brak danych o nośniku");
            const detailsUrl = item.source || albumSource;
            credit.hidden = !detailsUrl;
            if (detailsUrl) {
                credit.href = detailsUrl;
                credit.textContent = isArtist ? "Źródło i licencja zdjęcia" : "Pełne dane wydania";
            }
            setZoom(1);
            if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
                viewport.getAnimations().forEach(animation => animation.cancel());
                viewport.animate([{ opacity: .35, translate: (Math.sign(direction) * 16) + "px" },
                    { opacity: 1, translate: "0px" }], { duration: 230, easing: "ease-out" });
            }
            navigation();
        }
        function add(item) {
            if (signal.aborted || !item.url || seen.has(item.url) ||
                (!isArtist && items.length >= albumCoverLimit)) return;
            seen.add(item.url);
            items.push(item);
            if (current < 0) select(0);
            else navigation();
        }
        image.addEventListener("load", () => {
            if (about && !signal.aborted) {
                if (original) original.style.display = "none";
                dialog.hidden = false;
            }
        });
        image.draggable = false;
        image.addEventListener("pointerdown", event => {
            if (event.button !== 0) return;
            drag = { x: event.clientX, y: event.clientY, panX, panY, moved: false };
            image.setPointerCapture(event.pointerId);
        });
        image.addEventListener("pointermove", event => {
            if (!drag || zoom === 1) return;
            const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
            if (Math.hypot(dx, dy) < 4 && !drag.moved) return;
            drag.moved = true;
            image.style.transition = "none";
            image.style.cursor = "grabbing";
            panX = drag.panX + dx;
            panY = drag.panY + dy;
            positionImage();
        });
        image.addEventListener("pointerup", event => {
            if (!drag) return;
            const moved = drag.moved;
            drag = undefined;
            image.style.transition = "";
            image.style.cursor = zoom === 1 ? "zoom-in" : "grab";
            if (!moved) setZoom(zoom === 1 ? 2 : 1, event);
        });
        image.addEventListener("lostpointercapture", () => {
            drag = undefined;
            image.style.transition = "";
            image.style.cursor = zoom === 1 ? "zoom-in" : "grab";
        });
        image.addEventListener("error", () => {
            const item = items[current];
            if (!item || signal.aborted) return;
            if (item.full && item.full !== item.url) {
                const failed = image.getAttribute("src");
                if (failed === item.url) item.url = item.full;
                item.full = undefined;
                setZoom(1);
                return;
            }
            items.splice(current, 1);
            const nearest = Math.min(current, items.length - 1);
            current = -1;
            if (nearest >= 0) select(nearest);
            else {
                image.hidden = medium.hidden = credit.hidden = true;
                caption.textContent = "Nie udało się wyświetlić obrazu.";
                if (about && original) {
                    original.style.display = originalDisplay;
                    dialog.hidden = true;
                }
                navigation();
            }
        });
        dialog.addEventListener("keydown", event => {
            if (event.key === "ArrowLeft") select(current - 1);
            else if (event.key === "ArrowRight") select(current + 1);
            else if (event.key === "+" || event.key === "=") setZoom(zoom + 0.5);
            else if (event.key === "-") setZoom(zoom - 0.5);
            else return;
            event.preventDefault();
        });
        dialog.addEventListener("click", event => {
            if (event.target !== dialog) return;
            const { left, right, top, bottom } = dialog.getBoundingClientRect();
            if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close();
        });
        function cleanup() {
            controller.abort();
            if (preloadFrame !== undefined) cancelAnimationFrame(preloadFrame);
            preloaded.clear();
            if (original) original.style.display = originalDisplay;
            if (coverDialog === dialog) coverDialog = undefined;
            dialog.remove();
            if (!about && button.isConnected) button.focus();
        }

        navigation();
        medium.hidden = true;
        if (about) {
            dialog.hidden = true;
            dialog.close = cleanup;
            dialog.dataset.pwEmbedded = spotifyArtistId;
            (original ?? about.querySelector(".A9tuM6Z5sna0RfRdQYig")).before(dialog);
            for (const native of original?.querySelectorAll("li img") ?? []) {
                add({ url: native.currentSrc || native.src, caption: "Zdjęcie Spotify" });
            }
        } else {
            dialog.addEventListener("close", cleanup, { once: true });
            document.body.append(dialog);
            dialog.showModal();
            close.focus();
        }
        const spotifyImage = isArtist ? button.closest(".main-entityHeader-container")
            ?.querySelector("img.main-entityHeader-image, .main-entityHeader-imageContainer img") :
            button.querySelector("img");
        if (spotifyImage?.currentSrc || spotifyImage?.src) {
            add({ url: spotifyImage.currentSrc || spotifyImage.src,
                caption: isArtist ? "Zdjęcie Spotify" : "Okładka w Spotify", medium: "wydanie cyfrowe (Spotify)" });
        }
        let requests;
        if (isArtist) {
            for (const photo of bundledArtistPhotos(spotifyArtistId)) add(photo);
            requests = [
                spotifyArtistPhotos(spotifyArtistId).then(photos => {
                    for (const photo of photos) add({ ...photo, caption: "Zdjęcie Spotify" });
                }),
                artistPhotos(title, spotifyArtistId, signal).then(photos => photos.forEach(add))
            ];
        } else {
            const dateRequest = getAlbumDate(title, artist, albumId, signal);
            dateRequest.then(result => {
                if (signal.aborted) return;
                dateField.textContent = "Data wydania: " +
                    (result ? displayReleaseDate(result.date) : "brak danych");
                if (result?.groupId) {
                    albumSource = musicBrainz + "/release-group/" + result.groupId;
                    if (current >= 0 && !items[current].source) {
                        credit.href = albumSource;
                        credit.textContent = "Pełne dane wydania";
                        credit.hidden = false;
                    }
                }
            }).catch(() => {
                if (!signal.aborted) dateField.textContent = "Data wydania: chwilowo niedostępna";
            });
            requests = [
                geniusCovers(title, artist, signal).then(({ covers }) => {
                    for (const cover of covers) add({ ...cover, caption: "Genius · " + cover.name });
                }),
                archiveCovers(title, artist, albumId, signal).then(covers => {
                    for (const cover of covers) add({ ...cover, caption: "Cover Art Archive · " + cover.name });
                })
            ];
        }
        Promise.allSettled(requests).then(results => {
            if (signal.aborted) return;
            note.textContent = items.length > 1 ? "" : results.some(r => r.status === "rejected") ?
                "Nie udało się pobrać wszystkich zdjęć ze źródeł zewnętrznych." : "Brak dodatkowych zdjęć.";
        });
    }


    function formatDate(date) {
        const parts = date.split("-").map(Number);
        if (parts.length === 1) return date;
        const [year, month, day = 1] = parts;
        const options = { year: "numeric", month: "long", timeZone: "UTC" };
        if (parts.length === 3) options.day = "numeric";
        return new Intl.DateTimeFormat("pl-PL", options).format(new Date(Date.UTC(year, month - 1, day)));
    }

    function displayReleaseDate(date) {
        return formatDate(date) + (date.length < 10 ? " (brak dokładnego dnia)" : "");
    }

    function albumType(header) {
        const label = normalize(header?.querySelector(":scope > span:first-child")?.textContent ?? "");
        return { album: "Album", ep: "EP", singiel: "Single", single: "Single" }[label];
    }

    function getAlbumDate(title, artist, albumId, signal, onRetry) {
        signal.throwIfAborted();
        const type = albumType(document.querySelector("main .main-entityHeader-headerText"));
        const key = JSON.stringify([albumId, title, artist, type]);
        if (cache.has(key)) return cache.get(key);
        if (cache.size >= 200) cache.delete(cache.keys().next().value);
        const request = lookup(originalTitle(title), artist, type, AbortSignal.timeout(60000), onRetry);
        cache.set(key, request);
        request.catch(() => {
            if (cache.get(key) === request) cache.delete(key);
        });
        return request;
    }

    function render(message, link, linkText) {
        label.textContent = message;
        if (!link) return;
        const source = document.createElement("a");
        source.href = link;
        source.target = "_blank";
        source.rel = "noopener noreferrer";
        source.style.cssText = "color:inherit;text-decoration:underline";
        source.textContent = linkText;
        label.append(source);
    }

    function refresh() {
        const path = history.location?.pathname ?? location.pathname;
        const artistPage = /^\/artist\/([a-z0-9]+)\/?$/i.exec(path);
        const album = /^\/album\/([a-z0-9]+)\/?$/i.exec(path);
        const header = document.querySelector("main .main-entityHeader-headerText");
        const artistHeader = artistPage ? header ?? document.querySelector("main h1")?.parentElement : null;
        if (coverDialog?.dataset.pwEmbedded && !coverDialog.isConnected) coverDialog.close();
        if (artistPage && !coverDialog) {
            const about = document.querySelector(".YH4IQI_NEKM1UEiOOfBi");
            const artistTitle = artistHeader?.querySelector("h1")?.textContent.trim();
            if (artistTitle && about?.querySelector(".tVKPr4Sk5YIH75UH7_iJ, .A9tuM6Z5sna0RfRdQYig")) {
                openGallery(artistGalleryButton, artistTitle, { spotifyArtistId: artistPage[1], about });
            }
        }
        if (artistHeader?.querySelector("h1")) {
            if (artistGalleryButton.parentElement !== artistHeader) artistHeader.append(artistGalleryButton);
        } else {
            artistGalleryButton.remove();
        }
        const heading = header?.querySelector("h1");
        const title = heading?.textContent.trim();
        const artistLink = Array.from(header?.querySelectorAll('a[href*="/artist/"]') ?? [])
            .find(link => link.textContent.trim());
        const artist = artistLink?.textContent.trim();
        const metadata = artistLink?.closest(".main-entityHeader-metaData") ??
            header?.querySelector(".main-entityHeader-metaData, .main-entityHeader-details");
        if (!album || !title || !artist) {
            visibleKey = undefined;
            label.remove();
            toggle.remove();
            return;
        }

        const buttonRow = metadata ?? header;
        if (toggle.parentElement !== buttonRow) buttonRow.append(toggle);
        if (!enabled) return;

        const type = albumType(header);
        const searchTitle = originalTitle(title);
        const key = JSON.stringify([album[1], title, artist, type]);
        if (label.parentElement !== header) header.append(label);
        if (visibleKey === key) return;
        visibleKey = key;
        const signal = enabledSession.signal;
        render("Pierwsze wydanie · Sprawdzanie…");

        const manualSearch = new URL("/search", musicBrainz);
        manualSearch.search = new URLSearchParams({
            query: artist + " " + searchTitle, type: "release_group"
        });
        getAlbumDate(title, artist, album[1], signal, attempt => {
            if (!signal.aborted && visibleKey === key) {
                render("Pierwsze wydanie · Ponawiam połączenie (" + attempt + " z 6)…");
            }
        }).then(result => {
            if (signal.aborted || visibleKey !== key) return;
            if (result) {
                render("Pierwsze wydanie · " + displayReleaseDate(result.date) + " · ",
                    result.link, result.source ?? "MusicBrainz");
            } else {
                render("Pierwsze wydanie · Brak jednoznacznej daty · ", manualSearch.href, "Sprawdź w MusicBrainz");
            }
        }).catch(() => {
            if (signal.aborted || visibleKey !== key) return;
            render("Pierwsze wydanie · Błąd połączenia · ", manualSearch.href, "Sprawdź w MusicBrainz");
            const retry = document.createElement("button");
            retry.type = "button";
            retry.textContent = "Spróbuj ponownie";
            retry.style.cssText = "margin-inline-start:8px;color:inherit";
            retry.addEventListener("click", () => {
                visibleKey = undefined;
                refresh();
            });
            label.append(retry);
        });
    }

    function scheduleRefresh() {
        if (refreshTimer !== undefined) return;
        refreshTimer = setTimeout(() => {
            refreshTimer = undefined;
            refresh();
        }, 150);
    }

    history.listen(() => {
        coverDialog?.close();
        artistGalleryButton.remove();
        visibleKey = undefined;
        label.remove();
        toggle.remove();
        scheduleRefresh();
    });

    artistGalleryButton.addEventListener("click", () => {
        const path = history.location?.pathname ?? location.pathname;
        const artistPage = /^\/artist\/([a-z0-9]+)\/?$/i.exec(path);
        const artist = artistGalleryButton.parentElement?.querySelector("h1")?.textContent.trim();
        if (!artistPage || !artist) return;
        const aboutButton = document.querySelector("main .EL72aqfEEmYZtgixFyLs button.qLRCOUHINaVfhHXdVtNi");
        if (aboutButton) aboutButton.click();
        else openGallery(artistGalleryButton, artist, { spotifyArtistId: artistPage[1] });
    });

    document.addEventListener("click", event => {
        if (event.button !== 0 || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
        const path = history.location?.pathname ?? location.pathname;
        const album = /^\/album\/([a-z0-9]+)\/?$/i.exec(path);
        if (!album) return;
        const cover = event.target.closest?.(
            "main button.main-entityHeader-imageContainerClickable, main button.main-entityHeader-imageContainer");
        const header = cover?.closest(".main-entityHeader-container")
            ?.querySelector(".main-entityHeader-headerText") ??
            (cover && document.querySelector("main .main-entityHeader-headerText"));
        const title = header?.querySelector("h1")?.textContent.trim();
        const artist = Array.from(header?.querySelectorAll('a[href*="/artist/"]') ?? [])
            .map(link => link.textContent.trim()).find(Boolean);
        if (!title || !artist) return;
        event.preventDefault();
        event.stopPropagation();
        openGallery(cover, title, { artist, albumId: album[1] });
    }, true);

    function updateToggle() {
        toggle.setAttribute("aria-checked", String(enabled));
        toggleTrack.style.backgroundColor = enabled ? "#15803d" : "#686868";
        toggleTrack.style.justifyContent = enabled ? "flex-end" : "flex-start";
    }

    toggle.addEventListener("click", () => {
        enabled = !enabled;
        spicetify.LocalStorage.set(enabledKey, String(enabled));
        updateToggle();
        if (enabled) {
            enabledSession = new AbortController();
            refresh();
        } else {
            enabledSession.abort();
            visibleKey = undefined;
            label.remove();
        }
    });
    updateToggle();
    new MutationObserver(scheduleRefresh).observe(document.body, {
        childList: true, subtree: true, characterData: true
    });
    refresh();
})();
