/**
 * @name MusicThemeBlend
 * @author Ambralin & kaan (original), adapted for vilchu
 * @description Blends Spotify covers and YouTube Music artwork or video thumbnails into Discord. CSS-only colouring by default, with optional detailed popout and full colour matching.
 * @version 1.5.1
 * @source https://github.com/Ambralin/MusicTheme_BD-Plugin/
 */

// Adapted from the supplied MusicTheme 1.6.1. No automatic upstream updates:
// the upstream version replaces surface colours, including transparent ones.
const NAME = "MusicThemeBlend";
const PALETTE = NAME + "-palette";
const EVENT = "SELF_PRESENCE_STORE_UPDATE";
const DEFAULT_STRENGTH = 30;
const MAX_BYTES = 8 * 1024 * 1024;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Only artwork hosts used by the supported players. Never load a URL from a
// song title, a status message, or an arbitrary Discord activity.
function artwork(activity) {
    const asset = activity?.assets?.large_image ?? activity?.assets?.largeImage;
    if (typeof asset !== "string" || !asset) return null;
    if (activity.name === "Spotify" && /^spotify:[a-z0-9]+$/i.test(asset)) {
        return "https://i.scdn.co/image/" + asset.slice(8);
    }
    let raw = asset;
    const external = /^mp:external\/[^/]+\/https\/(.+)$/i.exec(asset);
    if (external) raw = "https://" + external[1];
    else if (/^mp:attachments\//.test(asset)) raw = "https://media.discordapp.net/" + asset.slice(3);
    else if (/^\d+$/.test(asset) && /^\d+$/.test(activity.application_id || "")) {
        raw = "https://cdn.discordapp.com/app-assets/" + activity.application_id + "/" + asset + ".png";
    }
    try {
        const url = new URL(raw);
        if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
        const hosts = ["i.scdn.co", "image-cdn-ak.spotifycdn.com", "image-cdn-fa.spotifycdn.com",
            "cdn.discordapp.com", "media.discordapp.net", "images-ext-1.discordapp.net",
            "images-ext-2.discordapp.net", "img.youtube.com"];
        if (!hosts.includes(url.hostname) && !/(^|\.)(googleusercontent\.com|ytimg\.com|ggpht\.com)$/.test(url.hostname)) return null;
        return url.href;
    } catch { return null; }
}

// Read only structured activity fields. A player can supply a long, signed
// thumbnail that Discord replaces with an application logo. A video ID
// lets us request a fixed still image without following the playback URL.
function activityLinks(a) {
    return [a.details_url, a.detailsUrl, a.state_url, a.stateUrl, a.url,
        a.assets?.large_url, a.assets?.largeUrl,
        ...(Array.isArray(a.metadata?.button_urls) ? a.metadata.button_urls : []),
        ...(Array.isArray(a.buttons) ? a.buttons.map(b => b?.url) : [])]
        .filter(link => typeof link === "string");
}

function videoId(a, image, links) {
    const valid = id => typeof id === "string" && /^[\w-]{11}$/.test(id);
    for (const link of links) {
        try {
            const u = new URL(link);
            if (u.username || u.password || u.port) continue;
            const path = u.pathname.split("/");
            let id;
            if (u.protocol === "ytmd:" && u.hostname === "play") id = path[1];
            if (u.protocol === "https:") {
                if (/^(?:(?:music|www|m)\.)?youtube\.com$/.test(u.hostname))
                    id = u.searchParams.get("v") || (["shorts","embed","live"].includes(path[1]) && path[2]);
                if (u.hostname === "youtu.be") id = path[1];
            }
            if (valid(id)) return id;
        } catch { /* not a playback link */ }
    }
    const match = /\/(?:vi|vi_webp|an_webp|sb)\/([\w-]{11})\//.exec(image || "");
    return match?.[1] || [a.metadata?.video_id, a.metadata?.videoId, a.video_id,
        a.videoId, a.sync_id, a.syncId].find(valid);
}

function coverSources(a) {
    const type = Number(a?.type);
    if (type === 2 && a?.name === "Spotify") return [artwork(a)].filter(Boolean);
    if (![0, 2, 3].includes(type)) return null;
    const links = activityLinks(a);
    const music = /^youtube\s*music(?: desktop(?: app)?)?$/i.test(a.name || "") ||
        String(a.application_id ?? a.applicationId) === "1143202598460076053" ||
        (/^youtube$/i.test(a.name || "") && links.some(s => /^https:\/\/music\.youtube\.com\//i.test(s)));
    if (!music) return null;
    const image = artwork(a);
    const id = videoId(a, image, links);
    const thumbnail = id && "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg";
    const logo = image && /^https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/app-assets\//i.test(image);
    // Keep normal album artwork first. Skip fixed application logos entirely.
    return [...new Set([!logo && image, thumbnail].filter(Boolean))];
}

// Only main Discord surfaces. Avoid generic title, bar and container matches.
const part = name => ':is([class^="' + name + '_"], [class*=" ' + name + '_"])';
const base = ':is(.base_pog62O, ' + part("base") + ':has(> ' + part("content") + ' ' + part("sidebarList") + '))';
const surfaces = [
    ...["sidebarList", "chatContent", "guilds", "peopleColumn", "nowPlayingColumn",
        "friendsEmpty", "applicationStore", "shop"].map(part),
    // A group DM can use a different outer wrapper than a server.
    part("members"), part("membersWrap") + ":not(:has(" + part("members") + "))",
    ".bar_3zSH5d", base + " > " + part("bar"),
    ".title_z_gUBg", part("subtitleContainer") + " " + part("title"),
    part("subtitleContainer") + ":not(:has(" + part("title") + "))",
    part("chat") + " > section" + part("container")
].join(",\n    ");

// Discord versions place the gradient on different elements. Never copy a
// URL or an arbitrary CSS declaration into our stylesheet. Only accept
// browser-validated, already-resolved gradient values.
function gradient(value) {
    const v = (value || "").trim();
    if (!/^(?:repeating-)?(?:linear|radial|conic)-gradient\(/i.test(v) ||
        /[;{}\\@]|(?:url|image|image-set|var|attr|paint)\s*\(/i.test(v)) return "";
    return CSS.supports("background-image", v) ? v : "";
}

function backdropRules(wash, lean = false) {
    const mount = document.getElementById("app-mount");
    const rules = [];
    // The style from the previous song is removed before these reads. This
    // prevents colours from accumulating when tracks or slider values change.
    const token = [document.documentElement, document.body, mount].filter(Boolean)
        .map(el => gradient(getComputedStyle(el).getPropertyValue("--custom-theme-background")))
        .find(Boolean);
    if (token) {
        rules.push(":root, body, #app-mount, :root.custom-theme-background { --custom-theme-background: " +
            wash + ", " + token + " !important; }");
    }

    // Some releases paint the outer gradient directly, or provide it through
    // an inline CSS variable. Target the actual image as well as the token.
    // These rules replace, rather than stack on, the already tinted token.
    const baseSelector = lean ? ".base_pog62O" : base;
    const app = "#app-mount > " + part("app");
    const candidates = [":root", "body", "#app-mount", app,
        "#app-mount > " + part("bg"), app + " > " + part("bg"),
        "#app-mount " + baseSelector, "#app-mount " + part("appMount")];
    let painted = false;
    let native = token;
    for (const selector of candidates) {
        const node = document.querySelector(selector);
        if (!node) continue;
        // Include generated backdrop layers, but never create a new pseudo-element.
        for (const pseudo of ["", "::before", "::after"]) {
            const style = getComputedStyle(node, pseudo || null);
            if (pseudo && (style.content === "none" || style.content === "normal")) continue;
            const original = gradient(style.backgroundImage);
            if (!original) continue;
            rules.push(selector + pseudo + " { background-image: " + wash + ", " + original + " !important; }");
            native ||= original;
            painted = true;
        }
    }
    if (!painted) {
        // Solid themes and versions which hide the gradient behind another
        // wrapper still get a tint across the frame and between panels.
        rules.push("#app-mount " + baseSelector + (lean ?
            " { background-image:linear-gradient(var(--mt-frame),var(--mt-frame))!important; }" :
            " { box-shadow: inset 0 0 0 100vmax var(--mt-frame) !important; }"));
    }
    return {rules, painted, native, hasGradient: Boolean(token || painted)};
}

// Distinguish Discord's full-screen overlay from the actual settings card.
// A dialog can either be the window itself or wrap a smaller window.
const standardSettings = part("standardSidebarView");
const settingsMarker = ':is(.sublist_cR4ic2, ' + standardSettings + ', ' +
    part("settingsSidebar") + ', [data-list-id="user-settings"], [data-list-item-id^="user-settings"])';
const innerSettings = ':is(.modalContentInner__F9ieB, ' + part("modalContentInner") +
    ':has(' + settingsMarker + '), ' + standardSettings + ')';
const settingsDialog = '[role="dialog"]:is([aria-label="User Settings" i], [aria-label="Server Settings" i], ' +
    '[aria-label="Channel Settings" i], [aria-label="Settings" i], :has(' + settingsMarker + ', .modalContentInner__F9ieB))';
// Use separate selector branches to avoid invalid nested :has() queries.
const wrapsSettings = ':has(.modalContentInner__F9ieB, ' + part("modalContentInner") + ', ' + standardSettings + ')';
const settingsWindow = ':is(' + innerSettings + ', ' + settingsDialog + ':not(' + wrapsSettings + '), ' +
    settingsDialog + ' ' + part("modalContentInner") + ':not([role="dialog"] [role="dialog"] *))';
const settingsOverlay = settingsDialog + wrapsSettings;
const settingsHost = ':is(' + ["layer", "root", "modal", "modalContent", "modalRoot", "modalContentWrapper", "focusLock"]
    .map(part).join(",") + '):has(.modalContentInner__F9ieB, .sublist_cR4ic2, ' +
    standardSettings + ', [role="dialog"][aria-label="User Settings" i]):not(' + settingsWindow +
    '):not(' + settingsOverlay + '):not(:has(' + part("chatContent") + '))';

// Keep buttons and their complete subtrees under Discord / the user's theme.
// Split microphone controls can have a wrapper and a separate chevron button.
const buttonScope = [
    "button", '[role="button"]', '[role="switch"]', '[role="checkbox"]', '[role="radio"]',
    'input[type="button"]', 'input[type="submit"]', 'input[type="reset"]', 'input[type="image"]',
    ".bd-button", ".bd-button-group", ".buttons_g6VwXp", ".actionButtons_9U6LUN",
    ...["button", "buttonWrapper", "iconButton", "buttonChevron", "buttonContainer",
        "audioButtonWithMenu", "winButton", "winButtons", "buttonGroup",
        "buttonWithMenu", "actionButton", "closeButton"].map(part)
].join(",");
const isButton = ":is(" + buttonScope + ")";
const outsideButtons = ":not(:where(" + isButton + ", " + isButton + " *))";
const floatingChild = '[role="menu"],[role="tooltip"],[role="listbox"],[role="dialog"],[role="alertdialog"],[popover],.bd-modal-root,' +
    ["popout", "tooltip", "menu", "picker", "autocomplete"].map(part).join(",");
const settingsDetail = ["nav", "aside", part("settingsSidebar"), part("sidebarRegion"), part("sidebar"),
    "input","textarea","select",'[role="textbox"]','[role="searchbox"]',
    ...["card","searchBar","input","searchBox","searchContainer","field","accountInfo","itemCard"].map(part)].join(",");

// Discord can render a mutuals panel as a button, or put its fill on
// a wrapper inside one. Keep the general button exclusion for actions.
const profileScope = [
    ".user-profile-popout", ".user-profile-modal", ".user-profile-sidebar",
    ".user-profile-default", ".user-profile-popout-container", ".user-profile",
    ...["userProfileOuter","userProfileInner","userProfileModal","userPopoutOuter",
        "userPopoutInner","userProfileSidebar","profileBody","userProfile","profilePanel",
        "profilePopout","profileCard","userProfilePopout","userPopout"].map(part)
].join(",");
const customProfile = [".user-profile-themed", ".user-profile-custom",
    part("userProfileOuterThemed"), part("userProfileInnerThemed"), part("profileThemed")].join(",");
const mutualHint = '[class*="mutual" i],[data-list-item-id*="mutual" i],[aria-label*="mutual" i]';
const cardHint = ["section","sectionContainer","profileSection","profileCard","card","row",
    "connectedAccount","gameCollection","userBadges","badgesContainer"].map(part).join(",");
const profileCandidate = [mutualHint, cardHint, "button", '[role="button"]',
    '[role="button"] > div', "button > div", part("container"), part("wrapper"),
    part("clickable"), part("sectionItem"), part("listItem"), part("panel")].join(",");

// An @handle is often a tiny copy button. Match its own background, never
// the whole row containing the display name, pronouns or server tag.
const handleHint = ["username","userName","userTagUsername","usernameText","usernameChip",
    "usernameWrapper","usernameContainer","handle","userHandle","userTag"].map(part).join(",");
const handleExclude = ['[role="heading"]',"h1","h2","h3","[contenteditable=true]",
    ...["displayName","nickname","globalName","pronouns","clanTag","guildTag","guildBadge",
        "primaryGuild","badge","role","bio","userBio","description","messageContent",
        "markup","activity","statusBubble","customStatus","mutualFriends","mutualGuilds"].map(part)
].join(",");

function profileHandle(el, context, style) {
    if (el.childElementCount > 3 || !el.matches("span,div,button,a,bdi,strong,small") ||
        el.closest(handleExclude)) return false;
    const label = el.textContent.replace(/[\u200B-\u200F\u2066-\u2069\uFEFF]/g, "").trim();
    if (!/^@?[\w.]{1,32}$/.test(label)) return false;
    // Some themes draw the @ as a generated prefix rather than a text node.
    if (!label.startsWith("@") && !el.matches(handleHint) && !el.querySelector(handleHint) &&
        !el.parentElement?.matches(handleHint)) return false;
    if (el.querySelector(handleExclude + ',button,[role="button"],input,textarea')) return false;
    if (style.display === "none" || style.backgroundImage !== "none" || style.maskImage !== "none" ||
        style.backgroundClip === "text") return false;
    const [r,g,b,a] = sampleColour(style.backgroundColor, context);
    return a >= 0.60 && Math.max(r,g,b) - Math.min(r,g,b) <= 40;
}

function profilePanel(el, context, style) {
    if (!el.matches(profileCandidate)) return false;
    if (style.backgroundImage !== "none" || style.maskImage !== "none" ||
        style.display === "none" || style.backgroundColor === "rgba(0, 0, 0, 0)") return false;
    // Replace solid neutral fills only. Leave art, accents, chips and
    // existing translucent panels alone.
    const [r,g,b,a] = sampleColour(style.backgroundColor, context);
    if (a < 0.65 || Math.max(r,g,b) - Math.min(r,g,b) > 40) return false;
    const control = el.closest('button,[role="button"]');
    const row = control || el;
    if (el.offsetWidth < 128 || el.offsetHeight < 30 || el.offsetHeight > 180) return false;
    if (row.querySelector("input,textarea,button,[role=button]")) return false;
    if (row.matches(mutualHint) || el.matches(mutualHint) || row.querySelector(mutualHint)) return true;
    // Some releases give both cards generic class names. Check only a
    // short UI label inside the profile, never chat messages.
    const label = Array.from(row.childNodes, node => node.textContent).join(" ");
    if (/^\s*(?:\d+\s*)?mutual\s+(?:friends?|servers?|guilds?)\b/i.test(label)) return true;
    if (control && (control.matches("button") || !row.matches(cardHint))) return false;
    return el.matches(cardHint) && parseFloat(style.borderTopLeftRadius) >= 4;
}

function profileRules(light) {
    // Let the tinted profile show through, like the existing translucent
    // cards. Keep a distinct hover fill without colouring the icons.
    const tint = "var(--mt-profile-tint)";
    const overlay = "linear-gradient(" + tint + ", " + tint + "), ";
    const prefix = ':is(#app-mount,body) [data-mtb-coat="profile"][data-mtb-coat]';
    const ink = light ? "0 0 0" : "255 255 255";
    const handle = ':is(#app-mount,body) [data-mtb-coat="handle"][data-mtb-coat]';
    return [handle + " { background: " + overlay + "rgb(" + ink + " / 12%) !important; }",
        handle + ":is(:hover,:focus-visible) { background: " + overlay + "rgb(" + ink + " / 17%) !important; }",
        prefix + " { background: " + overlay + "rgb(" + ink + " / 8%) !important; }",
        prefix + ":is(:hover,:focus-visible) { background: " + overlay + "rgb(" + ink + " / 13%) !important; }"
    ].join("\n");
}

// Remove the scroll-edge shading in Settings navigation. CSS covers
// effects that only appear after the first scroll, without a scroll handler.
function sidebarEdgeRules(root) {
    const nav = root + " :is(nav, aside, " + [
        "settingsSidebar","sidebarRegion","sidebarRegionScroller","navSidebar",
        "sidebar","sidebarContainer","sidebarScroller","settingsNav","navigation","sublist"
    ].map(part).join(",") + ', [data-list-id="user-settings"])';
    const edge = ':is([class*="shadow" i], [class*="gradient" i], [class*="fade" i], ' +
        '[class*="scrollEdge" i], [class*="scrollOverlay" i])';
    const scroll = ":is(" + ["scroller","scrollerBase","scrollContainer","scrollerWrap",
        "sidebarScroller","listScroller","scrollable","sidebarHeader","searchBar","searchContainer",
        "searchBarContainer","searchWrapper","stickyHeader","header"].map(part).join(",") + ")";
    const underNav = nav + " :is(" + scroll + ", " + edge + ", :has(.sublist_cR4ic2))";
    // The Settings search bar and list may share an unnamed wrapper.
    const wrap = root + " :is(div,section):has(.sublist_cR4ic2):not(" + settingsWindow + ")";
    const decoration = " { background-image: none !important; box-shadow: none !important; mask-image: none !important; }";
    const clear = " { background: transparent !important; box-shadow: none !important; filter: none !important; mask-image: none !important; }";
    const search = wrap + " > :is(div,header):has(input):not(:has(.sublist_cR4ic2))";
    const base = ":is(" + nav + ", " + underNav + ", " + wrap + ", " + search + ")" + outsideButtons;
    return [
        base + decoration,
        base + "::before, " + base + "::after" + clear,
        nav + " " + edge + ":empty" + outsideButtons + ",",
        wrap + " > " + edge + ":empty" + outsideButtons + ",",
        search + " > " + edge + ":empty" + outsideButtons + ",",
        nav + " :is(" + edge + ", " + scroll + ") > div:empty:not([class*='divider' i])" + outsideButtons + clear
    ].join("\n");
}

function inSettings(el, shells) {
    const shell = nearest(el, settingsWindow, shells);
    if (!shell) return false;
    const floating = el.closest(floatingChild);
    // A menu that opens over Settings keeps its usual solid popout treatment.
    return !floating || floating === shell || !shell.contains(floating);
}

function settingsCSS(wash, light) {
    // All internal panels share the opaque settings canvas. No chat or
    // wallpaper is visible behind the window, even at minimum tint strength.
    const canvas = wash + ", " + (light ? "#f5f5f7" : "#131320");
    const root = ":is(#app-mount, body) " + settingsWindow;
    const panes = ["contentRegion","contentRegionScroller","contentRegionShownSidebar",
        "sidebarRegionScroller","settingsContent","settingsPage","settingsScroller",
        "settingsContainer","contentContainer","pageBody","settingsMain","contentColumn",
        "customColumn","settingsHeader"].map(part);
    const nav = [part("sidebarRegion"), part("settingsSidebar"), part("navSidebar"), part("sidebar") + ":has(.sublist_cR4ic2)", 'aside:has(.sublist_cR4ic2)'];
    const divider = "rgb(0 0 0 / " + (light ? "6%" : "13%") + ")";
    return [
        sidebarEdgeRules(root),
        ":is(#app-mount, body) " + settingsHost + outsideButtons + " { background: transparent !important; }",
        // Only dim the area outside the card. Do not blur it or recolour
        // the scrim. Native backdrop layers remain in place.
        ":is(#app-mount, body) " + settingsOverlay + outsideButtons + " { background: rgb(0 0 0 / 42%) !important; backdrop-filter: none !important; }",
        root + outsideButtons + ", .mt-blend-settings { background: " + canvas + " !important; }",
        root + " :is(" + panes.join(", ") + ")" + outsideButtons + ",",
        root + " > :is(" + ["content","layout","main","wrapper","panel"].map(part).join(", ") + ")" + outsideButtons + ",",
        root + " " + part("sidebarRegion") + " " + part("sidebar") + outsideButtons + " { background: transparent !important; }",
        root + " :is(" + nav.join(", ") + ")" + outsideButtons + ",",
        root + " > :is(nav, aside, " + part("sidebar") + ", " + part("nav") + ")" + outsideButtons + ",",
        root + " " + part("sidebarRegionScroller") + ":not(" + part("sidebarRegion") + " *)" + outsideButtons + " {",
        "  background: " + divider + " !important;",
        "}",
        root + " " + part("sidebarRegion") + " :is(" + part("settingsSidebar") + ", " + part("sidebarRegionScroller") + ")" + outsideButtons + " { background: transparent !important; }"
    ].join("\n");
}

// Discord and third-party themes use several kinds of tooltip pointers.
// Match only the arrow, never icons inside the tooltip content.
const tipBox = ':is(' + part("tooltip") + ',[role="tooltip"])';
const tipShape = ':is(' + ["tooltipPointer","tooltipArrow","tooltipCaret"].map(part).join(",") +
    ',[data-popper-arrow],[data-floating-ui-arrow])';
const otherShape = ':is(' + ["arrow","caret","pointer"].map(part).join(",") + ')';
const tipPointer = ':is(' + tipShape + ', ' + tipBox + ' ' + otherShape + ', ' +
    tipBox + ' + ' + otherShape + ', ' + otherShape + ':has(+ ' + tipBox + '))';
const arrowShape = tipShape + "," + otherShape;
const profileRoots = profileScope + "," + customProfile;
const tipSvg = ':is(svg' + tipPointer + ', ' + tipPointer + ' svg, ' + tipBox + ' > svg[data-mtb-tip-svg])';

function tooltipFill(colour, light, strength) {
    // Opaque joint: an arrow cannot sample the blurred area under the bubble.
    // Use one colour for both so the seam stays invisible on gradients.
    return "color-mix(in srgb, " + colour(0, light ? 71 : 35, 100) +
        " " + strength + "%, " + (light ? "#f5f5f7" : "#131320") + ")";
}

function tooltipCSS() {
    const scope = ":is(#app-mount, body) ";
    const svg = scope + tipSvg + outsideButtons;
    const rules = [
        scope + tipBox + outsideButtons + " { background:var(--mt-tip-fill) !important; }",
        scope + tipPointer + outsideButtons + ", " + svg + " { color:var(--mt-tip-fill) !important; }",
        svg + ":not([fill=none]), " + svg + " :is(path,polygon,rect,use):not([fill=none]) { fill:var(--mt-tip-fill) !important; }",
        svg + " [stroke]:not([stroke=none]) { stroke:var(--mt-tip-fill) !important; }"
    ];
    for (const [attr, pseudo] of [[PAINT,""], [BEFORE,"::before"], [AFTER,"::after"]]) {
        for (const side of ["top","right","bottom","left","fill"]) {
            const tag = "[" + attr + '~="arrow-' + side + '"]';
            const property = side === "fill" ? "background" : "border-" + side + "-color";
            rules.push(scope + tag + tag + outsideButtons + pseudo + " { " + property + ":var(--mt-tip-fill) !important; }");
        }
    }
    return rules.join("\n");
}

// Inspect the visible edge rather than guessing from the placement. Discord
// can rotate the element and some themes draw the triangle on ::after.
function measureArrow(el, bubble, paints) {
    const visible = value => value && value !== "transparent" && value !== "rgba(0, 0, 0, 0)";
    for (const [attr, pseudo] of [[PAINT,""], [BEFORE,"::before"], [AFTER,"::after"]]) {
        if (bubble && !pseudo) continue;
        const css = getComputedStyle(el, pseudo || null);
        if (pseudo && (css.content === "none" || css.content === "normal")) continue;
        const edges = ["top","right","bottom","left"].filter(side =>
            parseFloat(css.getPropertyValue("border-" + side + "-width")) > 0 &&
            visible(css.getPropertyValue("border-" + side + "-color")));
        const parts = edges.length === 1 ? ["arrow-" + edges[0]] : [];
        if (visible(css.backgroundColor) || css.maskImage !== "none" || css.clipPath !== "none" ||
            css.backgroundImage.startsWith("linear-gradient(")) parts.push("arrow-fill");
        if (parts.length) paints.push([el, attr, parts.join(" ")]);
    }
}

// Some tooltips use an unnamed, absolutely positioned SVG next to the text.
// Only inspect direct children. A glyph in the content is not a pointer.
function markTipSvg(box, marks) {
    for (const node of box.querySelectorAll(":scope > svg")) {
        const style = getComputedStyle(node);
        const isArrow = style.position === "absolute" && parseFloat(style.width) <= 28 &&
            parseFloat(style.height) <= 28 && !node.matches('[role="img"], [aria-label], ' + part("icon"));
        marks.push([node, isArrow]);
    }
}

// Colour the actual painted layers, including portals outside #app-mount.
// Class names change regularly, so only use them for exclusions and hints.
// A transparent container needs no tint: the surface below already has one.
const PAINT = "data-mtb-coat";
const BEFORE = "data-mtb-before";
const AFTER = "data-mtb-after";
const MARKED = [PAINT, BEFORE, AFTER].map(a => "[" + a + "]").join(",");
const MEDIA = [
    "img", "picture", "video", "canvas", "svg", "iframe", "embed", "object", "audio",
    "script", "style", "link", "source", "noscript", "template",
    "[data-mtb-skip]", "input[type=color]", "[role=img]", "[role=switch]", "[role=checkbox]",
    "[role=radio]", "[role=slider]", "[role=progressbar]", "[role=meter]",
    ".mt-blend-settings", ".mt-blend-swatch",
    ...["avatar", "avatarWrapper", "icon", "emoji", "badge", "status", "banner",
        "backdrop", "scrim", "colorPickerSwatch", "colorSwatch", "swatch",
        "imageWrapper", "video", "artwork", "slider", "switch", "switchIndicator",
        "checkbox", "radioIndicator", "progressBar", "focusRing"].map(part)
].join(",");
const EXISTING = "#app-mount, #app-mount :is(" +
    [surfaces, base, part("bg"), part("appMount"), settingsWindow, settingsHost, settingsOverlay].join(",") + ")";
const POPUP = [
    '[role="dialog"]','[role="alertdialog"]','[role="listbox"]','[role="menu"]',
    '[role="tooltip"]','[popover]', '[data-popout-root]', '.bd-modal-root',
    ...["popout","popoutContainer","menu","tooltip","tooltipContent","modal",
        "root","container","layer","panel","card","autocomplete","picker",
        "userProfileOuter","userProfileInner","userPopoutOuter","userPopoutInner",
        "messagesPopoutWrap","settings","sidebar","header","contentRegion",
        "contentRegionScroller","sidebarRegionScroller","modalContentInner"].map(part)
].join(",");

function paletteCSS(wash, colour, light, strength) {
    // Background images are behind the content, so labels, icons, avatars
    // and text retain their colours. Lower-opacity fills need less tint.
    const soft = colour(0, light ? 74 : 34, strength * 0.48);
    const faint = colour(0, light ? 74 : 34, strength * 0.20);
    return [
        ":root {",
        "  --mt-opaque-tint: " + colour(0, light ? 74 : 34, strength) + ";",
        "  --mt-paint-full: " + wash + ";",
        "  --mt-paint-soft: linear-gradient(" + soft + "," + soft + ");",
        "  --mt-paint-faint: linear-gradient(" + faint + "," + faint + ");",
        "  --mt-profile-tint: " + colour(0, light ? 58 : 66, strength * 0.20) + ";",
        "  --mt-tip-fill: " + tooltipFill(colour, light, strength) + ";",
        "}"
    ].join("\n");
}

function surfaceRules() {
    const rules = [];
    for (const [attribute, pseudo] of [[PAINT, ""], [BEFORE, "::before"], [AFTER, "::after"]]) {
        rules.push(':is(#app-mount, body) [' + attribute + '="glass"]' + outsideButtons + pseudo +
            " { background: transparent !important; }");
        rules.push(':is(#app-mount, body) [' + attribute + '="gradient"]' + outsideButtons + pseudo +
            " { box-shadow: inset 0 0 0 100vmax var(--mt-opaque-tint) !important; }");
        for (const level of ["full", "soft", "faint"]) {
            const tag = '[' + attribute + '="' + level + '"]';
            rules.push(":is(#app-mount, body) " + tag + tag + outsideButtons + pseudo +
                " { background-image: var(--mt-paint-" + level + ") !important; }");
        }
    }
    return rules.join("\n");
}

// Computed colours are normally rgb()/rgba(). Resolve other colour spaces
// such as color-mix(in srgb, ...) using an isolated one-pixel canvas.
function sampleColour(value, context) {
    const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(value);
    if (m) return [+m[1], +m[2], +m[3], Number(m[4] ?? 1)];
    if (!context || !CSS.supports("color", value)) return [0,0,0,0];
    context.clearRect(0,0,1,1);
    context.fillStyle = value;
    context.fillRect(0,0,1,1);
    const [r,g,b,a] = context.getImageData(0,0,1,1).data;
    return [r,g,b,a/255];
}

// Discord repeats the same handful of classes on hundreds of rows. These
// selectors depend only on an element's own tag, class and attributes.
// Cache their answers for plain elements, never backgrounds, ancestry,
// stateful selectors or an element with role/other relevant attributes.
const IS_MEDIA = 1, IS_POPUP = 2, IS_ARROW = 4, IS_BUTTON = 8, IS_PROFILE = 16;
// Only these rightmost class prefixes or a dialog can match EXISTING.
// Keep structural :has() checks live for all potential layout nodes.
const layoutClass = /(?:^| )(?:base|bg|appMount|sidebarList|chatContent|guilds|peopleColumn|nowPlayingColumn|friendsEmpty|applicationStore|shop|members|membersWrap|bar|title|subtitleContainer|container|standardSidebarView|modalContentInner|layer|root|modal|modalContent|modalRoot|modalContentWrapper|focusLock)_/;
function existingSurface(el) {
    if (el.id === "app-mount") return true;
    if (typeof el.className === "string" && !layoutClass.test(el.className) &&
        el.getAttribute("role") !== "dialog") return false;
    return el.matches(EXISTING);
}

function localFlags(el, cache) {
    // All non-class attributes used by MEDIA, POPUP, arrowShape, buttonScope
    // and profileScope bypass the cache, including type on inputs.
    const simple = el.localName && el.localName !== "input" && !el.hasAttribute("role") &&
        !el.hasAttribute("data-mtb-skip") && !el.hasAttribute("popover") &&
        !el.hasAttribute("data-popout-root") && !el.hasAttribute("data-popper-arrow") &&
        !el.hasAttribute("data-floating-ui-arrow");
    const key = simple && (el.localName + " " + el.className);
    if (key) {
        const known = cache.get(key);
        if (known !== undefined) return known;
    }
    let bits = 0;
    if (el.matches(MEDIA)) bits = IS_MEDIA;
    else {
        if (el.matches(POPUP)) bits |= IS_POPUP;
        if (el.matches(arrowShape)) bits |= IS_ARROW;
        if (el.matches(buttonScope)) bits |= IS_BUTTON;
        if (el.matches(profileScope)) bits |= IS_PROFILE;
    }
    if (key && cache.size < 768 && key.length <= 384) cache.set(key, bits);
    return bits;
}

// Preserve the native closest() lookup at batch boundaries. Descendants
// inherit the parent's result unless their own classes change the answer.
function inside(el, selector, cache, matchesSelf) {
    const parent = el.parentElement;
    const known = parent && cache.get(parent);
    const yes = matchesSelf || (typeof known === "boolean" ? known : !!el.closest(selector));
    cache.set(el, yes);
    if (!matchesSelf && parent && known === undefined) cache.set(parent, yes);
    return yes;
}

// Cache ancestry only for this batch. Reparenting, theme changes and
// newly mounted portals cannot leave stale matches in the next frame.
function nearest(el, selector, cache) {
    if (cache.has(el)) return cache.get(el);
    const parent = el.parentElement;
    let match;
    if (parent && cache.has(parent)) {
        match = el.matches(selector) ? el : cache.get(parent);
    } else {
        match = el.closest(selector);
        if (parent && match !== el) cache.set(parent, match);
    }
    cache.set(el, match);
    return match;
}

class SurfacePainter {
    roots = new Set();
    changed = new Set();
    colours = new Map();
    classes = new Map();
    frame = null;
    fallback = null;
    observer = null;

    start(layers = null) {
        if (this.observer || !document.body) return;
        this.layers = layers;
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        this.context = canvas.getContext("2d", {willReadFrequently:true});
        this.observer = new MutationObserver(records => {
            const parents = new Set();
            for (const m of records) {
                if (m.type === "childList") {
                    if (m.target instanceof HTMLElement) parents.add(m.target);
                    for (const node of m.addedNodes) {
                        if (!(node instanceof HTMLElement)) continue;
                        this.roots.add(node);
                        if (node.matches(tipBox)) {
                            for (const adjacent of [node.previousElementSibling, node.nextElementSibling])
                                if (adjacent instanceof HTMLElement && adjacent.matches(otherShape)) this.changed.add(adjacent);
                        }
                    }
                } else if (m.target instanceof HTMLElement) {
                    // Root theme changes are already batched by themeObserver.
                    if (m.target === document.body || m.target === this.mount) continue;
                    if (m.attributeName === "role" || m.attributeName === "type" ||
                        m.target.id === "app-mount" ||
                        (m.attributeName === "class" && m.target.matches(profileRoots)))
                        this.roots.add(m.target);
                    else this.changed.add(m.target);
                }
            }
            // React can append many children to a single list in one commit.
            for (const parent of parents) {
                if (!parent.isConnected) continue;
                if (parent.matches(tipBox)) this.changed.add(parent);
                if (parent.closest(profileScope)) {
                    this.changed.add(parent);
                    if (parent.parentElement) this.changed.add(parent.parentElement);
                }
            }
            if (this.roots.size || this.changed.size) this.schedule();
        });
        for (const root of this.layers || [document.body]) this.observer.observe(root, {
            subtree:true, childList:true, attributes:true,
            attributeFilter:["class","style","open","aria-expanded","data-state","role","type"]
        });
        this.refresh();
    }

    refresh() {
        if (!this.observer) return;
        for (const root of this.layers || [document.body]) this.roots.add(root);
        this.flush();
    }

    schedule() {
        if (this.frame !== null) return;
        const paint = () => {
            if (this.frame === null) return;
            cancelAnimationFrame(this.frame);
            clearTimeout(this.fallback);
            this.frame = this.fallback = null;
            this.flush();
        };
        this.frame = requestAnimationFrame(paint);
        // A throttled desktop window may not get a frame for a long time.
        // Bound the queue of pending nodes until painting resumes.
        this.fallback = setTimeout(paint, 80);
    }

    level(style) {
        if (style.display === "none" || style.maskImage !== "none" || style.backgroundClip === "text") return "";
        if (style.backgroundImage !== "none") {
            // An existing image is never replaced. On gradient-only panels
            // use an inset layer if it will not displace a theme shadow.
            return style.boxShadow === "none" && gradient(style.backgroundImage) ? "gradient" : "";
        }
        const value = style.backgroundColor;
        if (!value || value === "rgba(0, 0, 0, 0)" || value === "transparent") return "";
        if (this.colours.has(value)) return this.colours.get(value);
        const [r,g,b,a] = sampleColour(value, this.context);
        const top = Math.max(r,g,b);
        const spread = top - Math.min(r,g,b);
        // Keep saturated accents, status dots, destructive actions and warnings.
        let result = "";
        if (a >= 0.045 && spread <= Math.max(28, top * 0.34)) {
            result = a >= 0.70 ? "full" : a >= 0.24 ? "soft" : "faint";
        }
        if (this.colours.size > 512) this.colours.clear();
        this.colours.set(value, result);
        return result;
    }

    flush() {
        const batch = this.changed;
        this.changed = new Set();
        for (const root of this.roots) {
            if (!root.isConnected) continue;
            // Do not walk a freshly mounted subtree twice.
            let parent = root.parentElement;
            while (parent && !this.roots.has(parent)) parent = parent.parentElement;
            if (parent) continue;
            batch.add(root);
            if (root.childElementCount === 0) continue;
            for (const node of root.querySelectorAll("*")) {
                if (node instanceof HTMLElement) batch.add(node);
            }
        }
        this.roots.clear();
        // Clear our own backgrounds before measuring. Group writes/reads so
        // every visited element sees the underlying theme, never last song's tint.
        for (const el of batch) {
            if (el.hasAttribute(PAINT)) el.removeAttribute(PAINT);
            if (el.hasAttribute(BEFORE)) el.removeAttribute(BEFORE);
            if (el.hasAttribute(AFTER)) el.removeAttribute(AFTER);
        }
        const paints = [], svgMarks = [];
        const profiles = new Map(), buttons = new Map(), shells = new Map(), skipped = new Map();
        for (const el of batch) {
            if (!el.isConnected || el === document.body) continue;
            const flags = localFlags(el, this.classes);
            if (flags & IS_MEDIA) continue;
            const button = inside(el, buttonScope, buttons, !!(flags & IS_BUTTON));
            const profile = inside(el, profileScope, profiles, !!(flags & IS_PROFILE));
            if (button && (!profile || el.closest(customProfile))) continue;
            const popup = !!(flags & IS_POPUP);
            const bubble = popup && el.matches(tipBox);
            const arrow = !!(flags & IS_ARROW) && el.matches(tipPointer);
            const style = getComputedStyle(el);
            // Most labels and positioning wrappers are transparent. Check
            // this first, before asking for mask, clip or Settings ancestry.
            const bg = style.backgroundColor;
            const hasColour = bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent";
            const plain = style.backgroundImage === "none";
            if (!popup && !arrow && !hasColour && plain) continue;
            const level = this.level(style);
            if (!popup && !arrow && !level && !(plain && profile && hasColour)) continue;
            if (existingSurface(el) || nearest(el, "[data-mtb-skip]", skipped)) continue;
            if (plain && hasColour && profile && !el.closest(customProfile)) {
                if (profileHandle(el, this.context, style)) {
                    paints.push([el, PAINT, "handle"]);
                    continue;
                }
                if (profilePanel(el, this.context, style)) {
                    paints.push([el, PAINT, "profile"]);
                    continue;
                }
            }
            if (button) continue;
            if (bubble || arrow) {
                if (bubble) markTipSvg(el, svgMarks);
                measureArrow(el, bubble, paints);
                continue;
            }
            // Only check Settings ancestry once per surface and only if a
            // real fill or pseudo-element needs it.
            let glass;
            if (level && level !== "faint")
                glass = inSettings(el, shells) && !el.matches(settingsDetail);
            if (level) paints.push([el, PAINT, glass ? "glass" : level]);
            if (popup) {
                for (const [attr, pseudo] of [[BEFORE, "::before"], [AFTER, "::after"]]) {
                    const ps = getComputedStyle(el, pseudo);
                    if (ps.content !== '""' && ps.content !== "''") continue;
                    if (ps.position !== "absolute" && ps.position !== "fixed") continue;
                    const layer = this.level(ps);
                    if (!layer) continue;
                    if (layer !== "faint" && glass === undefined)
                        glass = inSettings(el, shells) && !el.matches(settingsDetail);
                    paints.push([el, attr, layer !== "faint" && glass ? "glass" : layer]);
                }
            }
        }
        for (const [node, isArrow] of svgMarks) node.toggleAttribute("data-mtb-tip-svg", isArrow);
        for (const [el, attr, level] of paints) el.setAttribute(attr, level);
    }

    stop() {
        if (!this.observer) return;
        this.observer.disconnect();
        this.observer = null;
        this.layers = null;
        if (this.frame !== null) cancelAnimationFrame(this.frame);
        clearTimeout(this.fallback);
        this.frame = this.fallback = null;
        this.roots.clear();
        this.changed.clear();
        this.colours.clear();
        this.classes.clear();
        this.context = null;
        for (const svg of document.querySelectorAll("[data-mtb-tip-svg]")) svg.removeAttribute("data-mtb-tip-svg");
        for (const el of document.querySelectorAll(MARKED)) {
            for (const name of [PAINT, BEFORE, AFTER]) el.removeAttribute(name);
        }
    }
}

// Fast mode has no subtree observer. Discord applies this sheet to new
// channels and messages without sending the plugin any navigation events.
const modeLabels = {
    css: "CSS only (lightweight)",
    background: "Background only",
    extended: "Extended CSS (1.5.0)",
    popouts: "Detailed popouts",
    classic: "Full matching (1.4.5)"
};
const modeHelp = {
    css: "Uses the Smaller Fixes panel classes and colours. Some popouts may keep their original colours.",
    background: "Tints the main background only. Use this to compare switching speed.",
    extended: "Restores the previous CSS-only styling without scanning chats.",
    popouts: "Checks floating layers only. Chats and channel lists use CSS.",
    classic: "Checks the whole interface. Switching servers or DMs may take longer."
};

// Use the exact class names and inherited colour settings from Smaller
// Fixes. This mode has no relational selectors or per-message paint rules.
// Capture the underlying variables on :root before overriding them one
// level down, so a change of album cannot compound the previous colour.
function leanPalette(colour, light, strength) {
    const soft = (strength * 0.48).toFixed(3) + "%";
    const ink = colour(0, light ? 74 : 34, 100);
    const vars = [
        ["chat-bubble-default", 30], ["chat-bubble-default-hover", 40],
        ["chat-bubble-replying", 25], ["chat-bubble-replying-hover", 35],
        ["chat-bubble-mentioned", 25], ["chat-bubble-mentioned-hover", 35],
        ["popout-color", 55]
    ];
    const saved = [], tinted = [];
    for (const [name, opacity] of vars) {
        saved.push("--mt-base-" + name + ":var(--" + name + ",rgb(0 0 0 / " + opacity + "%));");
        tinted.push("--" + name + ":color-mix(in srgb," + ink + " " + soft +
            ",var(--mt-base-" + name + "));");
    }
    return ":root{" + saved.join("") + "} #app-mount{" + tinted.join("") + "}";
}

function leanLayoutCSS(light) {
    const canvas = light ? "#f5f5f7" : "#131320";
    const divider = light ? "6%" : "13%";
    const chip = "linear-gradient(var(--mt-profile-tint),var(--mt-profile-tint)),rgb(" +
        (light ? "0 0 0" : "255 255 255") + " / ";
    const win = ":is(.modalContentInner__F9ieB,[class^='standardSidebarView_'])";
    const profile = ":is(.user-profile-default,.user-profile-popout,.user-profile-modal,.user-profile-sidebar)";
    const normal = ":not(.user-profile-themed,.user-profile-themed *,.user-profile-custom,.user-profile-custom *)";
    const panels = [".chatContent_z_gUBg",".sidebarList_pog62O",".guilds_pog62O",".members_86es0b",
        ".bar_3zSH5d",".title_z_gUBg",".applicationStore_6U3jXZ","[class^='peopleColumn_']",
        "[class^='nowPlayingColumn_']","[class^='friendsEmpty_']","[class^='shop_']"];
    const list = ":is(aside,nav,[class^='settingsSidebar_'],[class^='sidebarRegion_'],[class^='sidebar_'])";
    return [
        "#app-mount :is(" + panels.join(",") + ") { background-image:linear-gradient(var(--mt-blend-tint),var(--mt-blend-tint))!important; }",
        "#app-mount .scrollableContainer_2x8-Qn > .inner_2x8-Qn { background-image:var(--mt-paint-soft)!important; }",
        // The modal keeps its own solid canvas and the outer scrim stays native.
        "#app-mount " + win + ",.mt-blend-settings { background:var(--mt-paint-full)," + canvas + "!important; }",
        "#app-mount " + win + " :is([class^='contentRegion_'],[class^='contentRegionScroller_'],[class^='settingsContent_'],[class^='settingsHeader_'],[class^='settingsPage_'],[class^='contentColumn_'],[class^='sidebarRegionScroller_']) { background:transparent!important; }",
        "#app-mount " + win + " > :is(main,[class^='layout_'],[class^='content_'],[class^='panel_']) { background:transparent!important; }",
        "#app-mount " + win + " " + list + " { background:rgb(0 0 0 / " + divider + ")!important; }",
        "#app-mount " + win + " " + list + " " + list + " { background:transparent!important; }",
        "#app-mount " + win + " " + list + " :is([class^='scroller_'],[class^='sidebarScroller_']) { mask-image:none!important;box-shadow:none!important; }",
        "#app-mount " + win + " " + list + " :is([class^='shadow' i],[class^='scrollShadow' i],[class^='gradient' i],[class^='fade' i]):empty,",
        "#app-mount " + win + " " + list + " :is([class^='scroller_'],[class^='searchContainer_'],[class^='sidebarHeader_'])::before,",
        "#app-mount " + win + " " + list + " :is([class^='scroller_'],[class^='searchContainer_'],[class^='sidebarHeader_'])::after { background:transparent!important;box-shadow:none!important; }",
        // Smaller Fixes menus already use the tinted --popout-color.
        "#app-mount :is([role=menu],[role=listbox],[popover],.bd-modal-root,[class^='emojiPicker_'],[class^='messagesPopoutWrap_'],[class^='autocomplete_'],[class^='expressionPicker_'],[class^='searchResultsWrap_']):not(.menu_M3qk4j,button,[role=button]) { background-image:var(--mt-paint-soft)!important; }",
        "#app-mount " + profile + normal + " > :is([class^='inner_'],[class^='userProfileInner_'],[class^='userPopoutInner_'])" + normal + " { background-image:var(--mt-paint-full)!important; }",
        "#app-mount " + profile + " :is([class^='username_'],[class^='usernameText_'],[class^='userTagUsername_'],[class^='usernameChip_'],[class^='handle_'])" + normal + " { background:" + chip + "12%)!important; }",
        "#app-mount " + profile + " :is([class^='mutual' i],[class^='section_'],[class^='profileSection_'],[class^='gameCollection_'],[aria-label*='mutual' i])" + normal + " { background:" + chip + "8%)!important; }",
        ":is(#app-mount,body) :is(.tooltip_3_v8qp,[role=tooltip],[class^='tooltip_']) { background:var(--mt-tip-fill)!important; }",
        ":is(#app-mount,body) :is(.tooltipPointer_3_v8qp,[class^='tooltipPointer_'],[class^='tooltipArrow_'],[class^='tooltipCaret_'],[data-popper-arrow],[data-floating-ui-arrow]) { color:var(--mt-tip-fill)!important; border-top-color:var(--mt-tip-fill)!important; fill:var(--mt-tip-fill)!important; }",
        ":is(#app-mount,body) :is(.tooltipPointer_3_v8qp,[class^='tooltipPointer_'],[class^='tooltipArrow_'],[class^='tooltipCaret_']) :is(path,polygon):not([fill=none]) { fill:var(--mt-tip-fill)!important; }"
    ].join("\n");
}

function compactSettingsCSS(light) {
    const canvas = light ? "#f5f5f7" : "#131320";
    const divider = light ? "6%" : "13%";
    const pane = ["contentRegion","contentRegionScroller","contentRegionShownSidebar",
        "sidebarRegionScroller","settingsContent","settingsPage","settingsScroller",
        "settingsContainer","contentContainer","pageBody","settingsMain","contentColumn",
        "customColumn","settingsHeader"].map(part).join(",");
    const nav = ["sidebarRegion","settingsSidebar","navSidebar","sidebar"].map(part).join(",");
    const guard = ":not(:where(button,[role=button],[role=switch],.bd-button))";
    // Nest these selectors once so that the Settings-matching logic is
    // limited to the modal. Never paint the entire dialog as the window.
    return [
        ":is(#app-mount,body) " + settingsHost + guard + " { background:transparent!important; }",
        ":is(#app-mount,body) " + settingsOverlay + guard + " { background:rgb(0 0 0 / 42%)!important; backdrop-filter:none!important; }",
        ".mt-blend-settings { background:var(--mt-paint-full)," + canvas + "!important; }",
        ":is(#app-mount,body) " + settingsWindow + guard + " {",
        " background:var(--mt-paint-full)," + canvas + "!important;",
        " & :is(" + pane + ")" + guard + ", & > :is(main," +
            ["content","layout","main","wrapper","panel"].map(part).join(",") + ")" + guard + " { background:transparent!important; }",
        " & :is(" + nav + ")" + guard + ", & > :is(nav,aside," + part("nav") + ") { background:rgb(0 0 0 / " + divider + ")!important; }",
        " & " + part("sidebarRegion") + " :is(" + nav + ") { background:transparent!important; }",
        " & :is(nav,aside," + nav + "," + part("sublist") + ") {",
        "   & :is([class*='shadow' i],[class*='scrollEdge' i],[class*='gradient' i],[class*='fade' i]):empty,",
        "   &::before, &::after, & :is([class*='scroller' i],[class*='searchContainer' i],[class*='sidebarHeader' i])::before,",
        "   & :is([class*='scroller' i],[class*='searchContainer' i],[class*='sidebarHeader' i])::after { background:transparent!important; box-shadow:none!important; }",
        "   & :is([class*='scroller' i],[class*='scrollContainer' i]) { box-shadow:none!important; mask-image:none!important; }",
        " }",
        "}"
    ].join("\n");
}

function quickPopupCSS(light) {
    const neutralProfile = ":is(" + profileScope + "):not(:where(" + customProfile + "))";
    const themed = ":where(" + customProfile + ")";
    const defaultOnly = ":not(" + themed + "," + themed + " *)";
    const ink = light ? "0 0 0" : "255 255 255";
    const chip = "linear-gradient(var(--mt-profile-tint),var(--mt-profile-tint)),rgb(" + ink + " / ";
    const popup = ["menu","popout","popoutContainer","messagesPopoutWrap","picker","emojiPicker",
        "autocomplete","searchResultsWrap","searchPopout","expressionPicker","quickSwitcher",
        "recentMentionsPopout","inbox","noiseCancellationPopout","quickswitcher","searchResults","resultsGroup"].map(part).join(",");
    const tip = ":is(#app-mount,body) ";
    const pointer = ":is(" + tipShape + "," + tipBox + " " + otherShape + ")";
    return [
        ":is(#app-mount,body) :is(" + popup + ",[role=menu],[role=listbox],[popover],.bd-modal-root)" +
            ":not(:where(button,[role=button])) { background-image:var(--mt-paint-soft)!important; }",
        "#app-mount .menu_M3qk4j::before { background-image:var(--mt-paint-soft)!important; }",
        "#app-mount .menu_M3qk4j { background-image:none!important; }",
        "#app-mount :is([role=dialog],[role=alertdialog]) > :is(" + part("root") + "," + part("modalRoot") + "):not(:has(.sublist_cR4ic2,.modalContentInner__F9ieB)) { background-image:var(--mt-paint-full)!important; }",
        "#app-mount " + neutralProfile + " {",
        "  &:not(" + themed + " *) {",
        "    & :is(" + part("userProfileInner") + "," + part("userPopoutInner") + "," + part("profileBody") +
            ")" + defaultOnly + ", & > " + part("inner") + defaultOnly + " { background-image:var(--mt-paint-full)!important; }",
        "    & :is(" + [part("username"),part("userTagUsername"),part("usernameChip"),part("handle"),part("usernameText"),part("userHandle")].join(",") +
            ")" + defaultOnly + ":not(:where([class*='displayName'],[class*='guildTag'],[class*='nickname'])) { background:" + chip + "12%)!important; }",
        "    & :is(" + ["mutualFriends","mutualGuilds","mutualServers","mutuals","mutualsButton","profileSection","gameCollection","section"].map(part).join(",") +
            ",[aria-label*='mutual' i])" + defaultOnly + " { background:" + chip + "8%)!important; }",
        "  }",
        "}",
        tip + tipBox + " { background:var(--mt-tip-fill)!important; }",
        tip + pointer + " { color:var(--mt-tip-fill)!important; border-top-color:var(--mt-tip-fill)!important; }",
        tip + pointer + ":is(svg), " + tip + pointer + " :is(svg,path,polygon):not([fill=none]) { fill:var(--mt-tip-fill)!important; }"
    ].join("\n");
}

function fastLayoutCSS(light, detailed) {
    const rules = [
        "#app-mount :is(" + surfaces + "):not(:where(button,[role=button],.bd-button)) {",
        "  box-shadow:inset 0 0 0 100vmax var(--mt-blend-tint)!important;",
        "}",
        // SmallerFixes paints the actual chat bubbles on these elements.
        "#app-mount .contents_2i8Bfm > .markup_ku1OHH:not(:empty),",
        "#app-mount :is(" + part("channelTextArea") + "," + part("scrollableContainer") + ") " + part("inner") +
            ":not(:where(button,[role=button])) { background-image:var(--mt-paint-soft)!important; }",
        compactSettingsCSS(light)
    ];
    if (detailed) rules.push(surfaceRules(), profileRules(light), tooltipCSS());
    else rules.push(quickPopupCSS(light));
    return rules.join("\n");
}

// Only use purpose-built floating layer roots. Never promote the app, a
// channel or the document to a popup root if Discord changes its markup.
function floatingLayers() {
    const selector = [part("layerContainer"),"[data-popout-root]",".bd-modal-root"].join(",");
    return Array.from(document.querySelectorAll(selector)).filter(el =>
        el !== document.body && el.id !== "app-mount" &&
        !el.querySelector("#app-mount," + part("chatContent") + "," + part("sidebarList")));
}

module.exports = class MusicThemeBlend {
    mode = "css";
    painter = new SurfacePainter();
    running = false;
    generation = 0;
    strength = DEFAULT_STRENGTH;
    status = "Waiting for a Spotify or YouTube Music listening activity.";

    start() {
        if (this.running) return;
        this.running = true;
        const preference = BdApi.Data.load(NAME, "colourMode");
        this.mode = Object.hasOwn(modeLabels, preference) ? preference : "css";
        const saved = BdApi.Data.load(NAME, "strength");
        this.strength = Number.isFinite(saved) ? clamp(saved, 0, 60) : DEFAULT_STRENGTH;
        this.painter.mount = document.getElementById("app-mount");
        this.themeObserver = new MutationObserver(changes => {
            if (!this.running || !this.renderKey || !(this.preview || this.cover)) return;
            const themeKey = cls => (cls || "").split(/\s+/).filter(c => /^(?:theme-|custom-theme|system-theme)/.test(c)).sort().join(" ");
            changes = changes.filter(m => m.oldValue !== m.target.getAttribute(m.attributeName));
            if (!changes.length) return;
            const changed = changes.some(m => {
                if (m.attributeName !== "style") return themeKey(m.oldValue) !== themeKey(m.target.className);
                if (this.mode === "classic") return true;
                // Ignore unrelated inline changes such as modal scroll locks.
                const background = value => (value || "").split(";").filter(rule =>
                    /^\s*(?:background(?:-image|-color)?|--[\w-]*(?:background|theme|gradient)[\w-]*)\s*:/i.test(rule)).join(";");
                return background(m.oldValue) !== background(m.target.getAttribute("style"));
            });
            if (!changed) {
                if (this.mode !== "classic") return;
                // Preserve local appearance changes such as a body class toggle.
                for (const m of changes) if (m.target !== document.documentElement)
                    this.painter.roots.add(m.target);
                if (this.painter.observer && this.painter.roots.size) this.painter.schedule();
                return;
            }
            clearTimeout(this.themeTimer);
            this.themeTimer = setTimeout(() => {
                this.render(true);
                if (this.painter.observer) this.painter.refresh();
            }, 80);
        });
        for (const node of [document.documentElement, document.body, document.getElementById("app-mount")]) {
            if (node) this.themeObserver.observe(node, {attributeFilter: ["class", "style"], attributeOldValue: true});
        }
        const W = BdApi.Webpack;
        this.store = W.getStore?.("SelfPresenceStore");
        const dispatcher = W.getByKeys?.("_dispatch", "subscribe", "unsubscribe", {searchExports: true})
            || W.getByKeys?.("_dispatch", {searchExports: true});
        if (dispatcher?.subscribe && dispatcher?.unsubscribe) {
            this.dispatcher = dispatcher;
            dispatcher.subscribe(EVENT, this.onPresence);
        } else if (this.store?.addChangeListener && this.store?.removeChangeListener) {
            this.store.addChangeListener(this.readPresence);
            this.storeListener = true;
        } else {
            this.setStatus("Discord's presence feed is unavailable. The preview still works.");
            return;
        }
        this.readPresence();
    }

    stop() {
        this.running = false;
        this.clearStyles();
        this.themeObserver?.disconnect();
        this.themeObserver = null;
        this.painter.mount = null;
        clearTimeout(this.themeTimer);
        this.generation++;
        this.controller?.abort();
        this.controller = null;
        clearTimeout(this.previewTimer);
        this.previewTimer = null;
        this.preview = null;
        this.cover = null;
        this.current = null;
        this.retryAfter = 0;
        this.statusNode = null;
        this.previewButton = null;
        this.swatch = null;
        this.dispatcher?.unsubscribe(EVENT, this.onPresence);
        if (this.storeListener) this.store?.removeChangeListener(this.readPresence);
        this.storeListener = false;
        this.dispatcher = this.store = null;
    }

    readPresence = () => {
        if (!this.running) return;
        try {
            const activities = this.store?.getActivities?.();
            if (Array.isArray(activities)) this.onPresence({activities});
        } catch {
            this.setStatus("Waiting for Discord's next listening update.");
        }
    };

    onPresence = (event) => {
        if (!this.running || !Array.isArray(event?.activities)) return;
        let sources = [], found = false;
        for (const activity of event.activities) {
            const urls = coverSources(activity);
            if (urls === null) continue;
            found = true;
            if (urls.length) sources = urls;
        }
        if (!sources.length) {
            this.generation++;
            this.controller?.abort();
            this.controller = null;
            this.current = this.cover = null;
            this.retryAfter = 0;
            this.setStatus(found ? "Player detected, but Discord supplied no usable cover or video link."
                : "Waiting for Spotify or YouTube Music.");
            this.render();
            return;
        }
        const key = JSON.stringify(sources);
        if (key === this.current && (this.controller || this.cover || Date.now() < this.retryAfter)) return;
        this.loadCover(sources, key);
    };

    async loadCover(sources, key) {
        const id = ++this.generation;
        this.controller?.abort();
        this.current = key;
        this.cover = null;
        this.setStatus("Reading the artwork colour…");
        for (const url of sources) {
            const controller = this.controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), sources.length > 1 ? 6000 : 12000);
            let bitmap;
            try {
                const options = {signal: controller.signal, credentials: "omit", redirect: "error"};
                const response = BdApi.Net?.fetch ? await BdApi.Net.fetch(url, options) : await fetch(url, options);
                if (!this.running || id !== this.generation) return;
                if (!response.ok) throw new Error("Artwork request failed");
                const type = response.headers.get("content-type")?.split(";")[0].trim();
                if (!/^image\/(png|jpe?g|webp|gif|avif)$/i.test(type || "")) throw new Error("Unsupported artwork");
                if (Number(response.headers.get("content-length")) > MAX_BYTES) throw new Error("Artwork too large");
                const bytes = await response.arrayBuffer();
                if (!bytes.byteLength || bytes.byteLength > MAX_BYTES) throw new Error("Invalid artwork size");
                if (!this.running || id !== this.generation) return;
                bitmap = await createImageBitmap(new Blob([bytes], {type}));
                if (!this.running || id !== this.generation) return;
                if (controller.signal.aborted) throw new Error("Timed out");
                this.cover = this.vibrantColor(bitmap);
                this.retryAfter = 0;
                this.setStatus(url.startsWith("https://i.ytimg.com/vi/") ?
                    "Using the video thumbnail colour." : "Using the current cover colour.");
                break;
            } catch {
                if (!this.running || id !== this.generation) return;
                this.cover = null;
            } finally {
                clearTimeout(timer);
                bitmap?.close();
                if (id === this.generation) this.controller = null;
            }
        }
        if (!this.running || id !== this.generation) return;
        if (!this.cover) {
            this.retryAfter = Date.now() + 30000;
            this.setStatus("Couldn't read the artwork. Discord's own colours are active.");
        }
        this.render();
    }

    changeMode(mode) {
        if (!Object.hasOwn(modeLabels, mode) || this.mode === mode) return;
        clearTimeout(this.themeTimer);
        this.clearStyles();
        this.mode = mode;
        BdApi.Data.save(NAME, "colourMode", mode);
        this.render();
    }

    clearStyles() {
        this.painter.stop();
        if (this.layoutLight !== undefined) BdApi.DOM.removeStyle(NAME);
        if (this.renderKey) BdApi.DOM.removeStyle(PALETTE);
        this.renderKey = this.layoutLight = this.layoutMode = this.backdrop = this.backdropRGB = undefined;
    }

    render(force = false) {
        if (!this.running) return;
        const rgb = this.preview || this.cover;
        if (this.swatch) {
            const swatch = rgb ? "rgb(" + rgb.join(", ") + ")" : "transparent";
            if (this.swatch.style.backgroundColor !== swatch) this.swatch.style.backgroundColor = swatch;
        }
        if (!rgb || !this.strength) {
            this.clearStyles();
            return;
        }
        const light = document.documentElement.classList.contains("theme-light") ||
            Boolean(document.querySelector("body.theme-light, #app-mount.theme-light"));
        const alpha = this.strength;
        const key = rgb.join(",") + ":" + alpha + ":" + light;
        if (!force && this.renderKey === key) return;
        const [h,s,l] = this.rgbToHsl(...rgb);
        const hue = Math.round(h);
        const sat = Math.round(Math.min(82, s));
        const tone = Math.round(clamp(l * 0.65, 24, 39));
        const colour = (hueOffset, level, opacity) =>
            "hsl(" + (hue + hueOffset + 360) % 360 + " " + sat + "% " + level + "% / " + opacity + "%)";
        const frame = colour(0, light ? 74 : tone, alpha);
        const wash = "linear-gradient(155deg, " + colour(-12, light ? 79 : tone + 6, alpha) + ", " +
            colour(12, light ? 70 : tone - 5, alpha) + ")";

        // The selectors do not depend on the artwork. Install them once per
        // light/dark mode. Only the small palette changes between songs.
        // In CSS mode no node lists are collected and SurfacePainter is
        // never started. Detailed mode watches only the floating containers.
        const layers = this.mode === "popouts" ?
            (this.painter.layers?.length && this.painter.layers.every(el => el.isConnected) ?
                this.painter.layers : floatingLayers()) : null;
        if (layers && this.painter.observer && this.painter.layers !== layers) this.painter.stop();
        const activeMode = layers && !layers.length ? "css" : this.mode;
        const lean = activeMode === "css" || activeMode === "background";
        const newLayout = this.layoutLight !== light || this.layoutMode !== activeMode;
        if (newLayout && this.layoutLight !== undefined) BdApi.DOM.removeStyle(NAME);
        if (this.renderKey) BdApi.DOM.removeStyle(PALETTE);
        // Read the native gradient without our palette. Slider events can
        // reuse the same backdrop, which references the new wash by variable.
        if (force || newLayout || !this.backdrop || this.backdropRGB !== rgb) {
            this.backdrop = backdropRules("var(--mt-paint-full)", lean);
            this.backdropRGB = rgb;
        }
        const panelAlpha = this.backdrop.hasGradient ? Math.round(alpha * 0.48 * 100) / 100 : alpha;
        const tint = colour(0, light ? 73 : tone, panelAlpha);
        const palette = activeMode === "background"
            ? [":root { --mt-frame:" + frame + "; --mt-paint-full:" + wash + "; }", ...this.backdrop.rules]
            : ["#app-mount { --mt-blend-tint: " + tint + "; --mt-frame: " + frame + "; }",
                ...this.backdrop.rules, paletteCSS(wash, colour, light, alpha)];
        if (activeMode === "css") palette.push(leanPalette(colour, light, alpha));
        BdApi.DOM.addStyle(PALETTE, palette.join("\n"));
        this.renderKey = key;
        if (newLayout) {
            const sheet = activeMode === "background" ? "" :
                activeMode === "css" ? leanLayoutCSS(light) :
                activeMode === "classic" ? [
                surfaceRules(),
                settingsCSS("var(--mt-paint-full)", light),
                profileRules(light),
                tooltipCSS(),
                "#app-mount :is(" + surfaces + ")" + outsideButtons + " {",
                "  box-shadow: inset 0 0 0 100vmax var(--mt-blend-tint) !important;",
                "}"
            ].join("\n") : fastLayoutCSS(light, activeMode === "popouts");
            if (sheet) BdApi.DOM.addStyle(NAME, sheet);
            this.layoutLight = light;
            this.layoutMode = activeMode;
        }
        if (activeMode === "classic" || activeMode === "popouts") this.painter.start(layers);
    }

    setStatus(text) {
        this.status = text;
        const label = this.preview ? "Preview active for 20 seconds, including Settings." : text;
        if (this.statusNode && this.statusNode.textContent !== label) this.statusNode.textContent = label;
    }

    endPreview() {
        clearTimeout(this.previewTimer);
        this.previewTimer = null;
        this.preview = null;
        if (this.previewButton) this.previewButton.textContent = "Preview for 20 seconds";
        this.setStatus(this.status);
        this.render();
    }

    getSettingsPanel() {
        const panel = document.createElement("div");
        panel.className = "mt-blend-settings";
        panel.style.cssText = "border-radius:10px;display:grid;gap:12px;padding:12px;color:var(--text-default,inherit)";
        const label = document.createElement("label");
        const value = document.createElement("span");
        const slider = document.createElement("input");
        slider.type = "range";
        slider.min = "0";
        slider.max = "60";
        slider.step = "1";
        slider.value = String(this.strength);
        slider.style.cssText = "width:100%;margin-top:8px";
        label.append("Album colour strength ", value, slider);
        value.textContent = this.strength + "%";
        slider.oninput = () => {
            this.strength = Number(slider.value);
            value.textContent = this.strength + "%";
            this.render();
        };
        slider.onchange = () => BdApi.Data.save(NAME, "strength", this.strength);
        const row = document.createElement("div");
        row.style.cssText = "display:flex;align-items:center;gap:10px";
        this.swatch = document.createElement("span");
        this.swatch.className = "mt-blend-swatch";
        this.swatch.style.cssText = "width:22px;height:22px;flex:none;border:1px solid currentColor;border-radius:50%";
        this.statusNode = document.createElement("span");
        row.append(this.swatch, this.statusNode);
        const button = this.previewButton = document.createElement("button");
        button.style.cssText = "padding:9px 16px;border-radius:8px;background:var(--brand-500,#5865f2);color:white;cursor:pointer;justify-self:start";
        button.textContent = this.preview ? "End preview" : "Preview for 20 seconds";
        button.disabled = !this.running;
        button.onclick = () => {
            if (this.preview) return this.endPreview();
            this.preview = [26, 201, 168];
            button.textContent = "End preview";
            this.setStatus(this.status);
            this.render();
            this.previewTimer = setTimeout(() => this.endPreview(), 20000);
        };
        const modeLabel = document.createElement("label");
        modeLabel.append("Colouring mode");
        const select = document.createElement("select");
        select.style.cssText = "display:block;width:100%;margin-top:8px;padding:8px;border-radius:6px;color:inherit;background:var(--background-surface-high,#292932)";
        for (const [key, title] of Object.entries(modeLabels)) {
            const option = document.createElement("option");
            option.value = key;
            option.textContent = title;
            select.append(option);
        }
        select.value = this.mode;
        const help = document.createElement("div");
        help.style.cssText = "font-size:13px;line-height:1.4;color:var(--text-muted,inherit)";
        help.textContent = modeHelp[this.mode];
        select.onchange = () => {
            this.changeMode(select.value);
            help.textContent = modeHelp[this.mode];
        };
        modeLabel.append(select);
        panel.append(modeLabel, help, label, row, button);
        this.setStatus(this.status);
        this.render();
        return panel;
    }

    // Colour clustering adapted from the supplied MusicTheme plugin.
    vibrantColor(img, k = 4, maxIterations = 10, sampleSize = 5000) {
        const canvas = document.createElement("canvas");

        const scale = Math.min(1, Math.sqrt(sampleSize / (img.width * img.height)));
        canvas.width = Math.max(1, Math.floor(img.width * scale));
        canvas.height = Math.max(1, Math.floor(img.height * scale));

        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;

        // Keep indices into the canvas instead of allocating an RGB array
        // per pixel. Retain the same sample order, weights and tie-breaking.
        const pixels = new Uint32Array(data.length / 4);
        const scores = new Float64Array(pixels.length);
        let count = 0, fallback = 0;
        for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] < 125) continue;
            const [, saturation, lightness] = this.rgbToHsl(data[i], data[i + 1], data[i + 2]);
            const usable = saturation >= 25 && lightness >= 15 && lightness <= 85;
            // Keep grey samples only until the first usable colour arrives.
            if (!usable && count) continue;
            const index = usable ? count++ : fallback++;
            pixels[index] = i;
            scores[index] = saturation * 0.7 + lightness * 0.3;
        }
        count ||= fallback;
        if (!count) throw new Error("No usable pixels");

        const centres = new Float64Array(k * 3);
        const sums = new Float64Array(k * 3);
        const sizes = new Uint32Array(k);
        const assignments = new Uint32Array(count);
        for (let j = 0; j < k; j++) {
            const offset = pixels[Math.floor((j + 0.5) * count / k)];
            centres[j * 3] = data[offset];
            centres[j * 3 + 1] = data[offset + 1];
            centres[j * 3 + 2] = data[offset + 2];
        }
        for (let iter = 0; iter < maxIterations; iter++) {
            sizes.fill(0);
            sums.fill(0);
            let changed = false;
            for (let i = 0; i < count; i++) {
                const offset = pixels[i];
                const r = data[offset], g = data[offset + 1], b = data[offset + 2];
                let nearest = 0, distance = Infinity;
                for (let c = 0; c < centres.length; c += 3) {
                    const dr = r - centres[c], dg = g - centres[c + 1], db = b - centres[c + 2];
                    const d = dr*dr + dg*dg + db*db;
                    if (d < distance) {
                        distance = d;
                        nearest = c;
                    }
                }
                const cluster = nearest / 3;
                if (assignments[i] !== cluster) changed = true;
                assignments[i] = cluster;
                sums[nearest] += r;
                sums[nearest + 1] += g;
                sums[nearest + 2] += b;
                sizes[cluster]++;
            }
            // Once membership repeats, every later iteration is identical.
            if (iter > 0 && !changed) break;
            for (let j = 0; j < k; j++) {
                if (!sizes[j]) continue;
                const c = j * 3;
                centres[c] = sums[c] / sizes[j];
                centres[c + 1] = sums[c + 1] / sizes[j];
                centres[c + 2] = sums[c + 2] / sizes[j];
            }
        }

        const totals = new Float64Array(k);
        for (let i = 0; i < count; i++) totals[assignments[i]] += scores[i];
        let best = 0, bestValue = -Infinity;
        for (let j = 0; j < k; j++) {
            if (!sizes[j]) continue;
            const weighted = (totals[j] / sizes[j]) * Math.log(sizes[j]);
            if (weighted > bestValue) {
                bestValue = weighted;
                best = j * 3;
            }
        }
        return [Math.round(centres[best]), Math.round(centres[best + 1]), Math.round(centres[best + 2])];
    }

    rgbToHsl(r, g, b) {
        r /= 255; g /= 255; b /= 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        let h, s, l = (max + min) / 2;

        if (max === min) {
            h = s = 0;
        } else {
            const d = max - min;
            s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
            switch(max) {
                case r: h = (g - b) / d + (g < b ? 6 : 0); break;
                case g: h = (b - r) / d + 2; break;
                case b: h = (r - g) / d + 4; break;
            }
            h /= 6;
        }
        return [h * 360, s * 100, l * 100];
    }

};
