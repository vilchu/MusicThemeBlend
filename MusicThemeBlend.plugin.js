/**
 * @name MusicThemeBlend
 * @author Ambralin & kaan (original), adapted for vilchu
 * @description Blends Spotify covers and YouTube Music artwork or video thumbnails into Discord. Lightweight CSS colouring with adjustable strength.
 * @version 1.5.33
 * @source https://github.com/Ambralin/MusicTheme_BD-Plugin/
 */

// Adapted from the supplied MusicTheme 1.6.1. No automatic upstream updates:
// the upstream version replaces surface colours, including transparent ones.
const NAME = "MusicThemeBlend";
const PALETTE = NAME + "-palette";
const EVENT = "SELF_PRESENCE_STORE_UPDATE";
const DEFAULT_STRENGTH = 30;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_CACHED_COLOURS = 64;
const TEMP_COLOUR_TTL = 5 * 60 * 1000;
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

function coverSources(a, memo) {
    const type = Number(a?.type);
    if (type === 2 && a?.name === "Spotify") return [artwork(a)].filter(Boolean);
    if (![0, 2, 3].includes(type)) return null;
    const links = /^youtube$/i.test(a.name || "") ? activityLinks(a) : null;
    const music = /^youtube\s*music(?: desktop(?: app)?)?$/i.test(a.name || "") ||
        String(a.application_id ?? a.applicationId) === "1143202598460076053" ||
        (/^youtube$/i.test(a.name || "") && links.some(s => /^https:\/\/music\.youtube\.com\//i.test(s)));
    if (!music) return null;
    const playbackLinks = links || activityLinks(a);
    // Ignore elapsed time and unrelated presence fields.
    const signature = JSON.stringify([
        a.name, String(a.application_id ?? ""), String(a.applicationId ?? ""),
        typeof (a.assets?.large_image ?? a.assets?.largeImage) === "string"
            ? (a.assets?.large_image ?? a.assets?.largeImage) : null,
        ...[a.metadata?.video_id, a.metadata?.videoId, a.video_id,
            a.videoId, a.sync_id, a.syncId].map(v => typeof v === "string" ? v : null),
        playbackLinks
    ]);
    if (memo?.signature === signature) return memo.urls;
    const image = artwork(a);
    const id = videoId(a, image, playbackLinks);
    const thumbnail = id && "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg";
    const logo = image && /^https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/app-assets\//i.test(image);
    // Keep normal album artwork first. Skip fixed application logos entirely.
    const urls = [...new Set([!logo && image, thumbnail].filter(Boolean))];
    if (memo) Object.assign(memo, {signature, urls});
    return urls;
}

// Inspect only three persistent roots and compare the final inline theme values.
function themeSignature() {
    return JSON.stringify([document.documentElement, document.body,
        document.getElementById("app-mount")].map(node => {
        if (!node) return null;
        const classes = [...node.classList].filter(c =>
            /^(?:theme-|custom-theme|system-theme)/.test(c)).sort();
        const style = node.style;
        const properties = Array.from(style).filter(name =>
            /^(?:background(?:-image|-color)?|--[\w-]*(?:background|theme|gradient)[\w-]*)$/i.test(name)
        ).sort().map(name => [name, style.getPropertyValue(name), style.getPropertyPriority(name)]);
        return [classes, properties];
    }));
}

// Only main Discord surfaces. Avoid generic title, bar and container matches.
const part = name => ':is([class^="' + name + '_"], [class*=" ' + name + '_"])';

// Discord versions place the gradient on different elements. Never copy a
// URL or an arbitrary CSS declaration into our stylesheet. Only accept
// browser-validated, already-resolved gradient values.
function gradient(value) {
    const v = (value || "").trim();
    if (!/^(?:repeating-)?(?:linear|radial|conic)-gradient\(/i.test(v) ||
        /[;{}\\@]|(?:url|image|image-set|var|attr|paint)\s*\(/i.test(v)) return "";
    return CSS.supports("background-image", v) ? v : "";
}

function backdropRules(wash) {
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
    const baseSelector = ".base_pog62O";
    const app = "#app-mount > " + part("app");
    const candidates = [":root", "body", "#app-mount", app,
        "#app-mount > " + part("bg"), app + " > " + part("bg"),
        "#app-mount " + baseSelector, "#app-mount " + part("appMount")];
    let painted = false;
    let headerBase;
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
            // Reuse the already validated frame gradient on the floating header.
            // A directly painted app background takes precedence over the root.
            if (!headerBase || selector.endsWith(part('bg')) || selector.endsWith(baseSelector)) {
                headerBase = wash + ", " + original;
            }
            painted = true;
        }
    }
    if (!painted) {
        // Solid themes and versions which hide the gradient behind another
        // wrapper still get a tint across the frame and between panels.
        rules.push("#app-mount " + baseSelector +
            " { background-image:linear-gradient(var(--mt-frame),var(--mt-frame))!important; }");
    }
    if (!headerBase) {
        const solid = "var(--background-base-lowest, var(--mt-tip-fill))";
        const surface = token ? "var(--background-gradient-app-frame," + wash + "," + token + ")"
            : "linear-gradient(" + solid + "," + solid + ")";
        headerBase = "linear-gradient(var(--mt-frame),var(--mt-frame))," + surface;
    }
    rules.push("#app-mount { --mt-header-backdrop:" + headerBase + "; }");
    return {rules, hasGradient: Boolean(token || painted)};
}

function tooltipFill(colour, light, strength) {
    // Opaque joint: an arrow cannot sample the blurred area under the bubble.
    // Use one colour for both so the seam stays invisible on gradients.
    return "color-mix(in srgb, " + colour(0, light ? 71 : 35, 100) +
        " " + strength + "%, " + (light ? "#f5f5f7" : "#131320") + ")";
}

function paletteCSS(wash, colour, light, strength) {
    // Background images are behind the content, so labels, icons, avatars
    // and text retain their colours. Lower-opacity fills need less tint.
    const soft = colour(0, light ? 74 : 34, strength * 0.48);
    return [
        ":root {",
        "  --mt-paint-full: " + wash + ";",
        "  --mt-guide-ink: " + colour(0, light ? 72 : 35, 100) + ";",
        "  --mt-paint-soft: linear-gradient(" + soft + "," + soft + ");",
        "  --mt-profile-tint: " + colour(0, light ? 58 : 66, strength * 0.20) + ";",
        "  --mt-tip-fill: " + tooltipFill(colour, light, strength) + ";",
        "}"
    ].join("\n");
}

// Use the exact class names and inherited colour settings from Smaller
// Fixes. There are no per-message paint rules.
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

// Discord uses distinct classes for the card and the full-screen backdrop.
// Keep these rules static across song changes, including in CSS-only mode.
const componentDetailsCSS = [
    // Collapsed sidebar Quest progress. Tint only the clipped artwork layer.
    "#app-mount .postEnrollmentBackground_ZzrVHV:not(.postEnrollmentBackgroundExpanded_ZzrVHV)::after { content:''; position:absolute; inset:0; pointer-events:none; background:var(--mt-paint-soft); }",
    // The pinned forum toolbar sits over scrolling messages. Give both states a solid base.
    "#app-mount .container_HeWz1C, #app-mount .header_HeWz1C { background:var(--mt-paint-soft),var(--mt-tip-fill)!important; }",
    // Private-channel welcome. Keep Discord's role dot, border and hover tint.
    "#app-mount .container_w6h4R2 .role_p3g15p { --background-base-low:var(--mt-tip-fill); }",
    // Quest title and reward strip. The player supplies its own black video surface.
    "#app-mount .modalContent_hFq1lM { background:var(--mt-paint-full),var(--mt-tip-fill)!important; }",
    // Native account and composer surfaces. Keep specificity below the
    // SmallerFixes split composer and its separate voice and account styles.
    ":where(#app-mount) :is(.panels_pog62O,.channelTextArea_z_gUBg,.channelTextArea_SY_P2T) { background:var(--mt-paint-full),var(--mt-tip-fill)!important; }",
    ":where(#app-mount :is(.channelTextArea_z_gUBg,.channelTextArea_SY_P2T)) .scrollableContainer_2x8-Qn { background:transparent!important; }",
    ":where(#app-mount .panels_pog62O) :is(.container_9U6LUN,.activityPanel_pog62O) { background:var(--mt-paint-soft)!important; }",

    // Join a Server and standard dialog cards. Leave the outer layer and controls alone.
    ":is(#app-mount,body) :is(.container_dvN-MP,.root__KoJTP,.footer__KoJTP,.modal_sg1OPw):not(.user-profile-modal,.user-profile-themed,.user-profile-modal-v2,.carouselModal_7QK1F9,.root_ZhNJfE,:has(.carouselModal_7QK1F9,.profileContentColumns_s3DB6Y)) { background-image:var(--mt-paint-full)!important; }",

    // The Settings panel and title bar sit inside an extra layout wrapper.
    // Let both show the same opaque gradient as the rest of the window.
    "#app-mount .modalContentInner__F9ieB :is(.content_3Rvb29,.contentHeader_3Rvb29,.contentBody_3Rvb29,.contentRegion_jnk11m,.contentRegionScroller_jnk11m) { background:transparent!important; }",
    "#app-mount .sidebar_cR4ic2 .fixedContent_cR4ic2::after { content:none!important; }",

    // Modern tooltips use an SVG caret, older ones use stacked CSS triangles.
    ":is(#app-mount,body) :is(.tooltip_ZDdyhE,.tooltip_3_v8qp) { background:var(--mt-tip-fill)!important; --tooltip-pointer-bg:var(--mt-tip-fill)!important; }",
    ":is(#app-mount,body) .caretIcon_ZDdyhE .caretFill_ZDdyhE { fill:var(--mt-tip-fill)!important; }",
    ":is(#app-mount,body) .caretIcon_ZDdyhE .caretStroke_ZDdyhE { stroke:var(--mt-tip-fill)!important; }",
    ":is(#app-mount,body) .tooltipPointer_3_v8qp,",
    ":is(#app-mount,body) .tooltipPointerBg_3_v8qp::before,",
    ":is(#app-mount,body) .tooltipPointerBg_3_v8qp::after { border-top-color:var(--mt-tip-fill)!important; }",

    // Recent Members shares one background across the header, rows and footer.
    // Leave selection, hover, roles and the new-members notice to Discord.
    "#app-mount :is(.mainTableContainer_-blG2T,.mainTableContainer_mg3aTC) { background-image:var(--mt-paint-full)!important; }",

    // SmallerFixes overlays messages with the header. Rebuild the sidebar stack
    // over a solid fallback, keeping the gradient aligned to the window.
    // Server Guide, Members, Channels & Roles and Boosts may mount their
    // toolbar outside the floating chat subtitle. Use one fixed paint stack.
    // Paint the list shell once. Discord's opaque server and private-channel
    // panels otherwise hide the palette when SmallerFixes is disabled.
    "#app-mount .sidebarList_pog62O :is(.container_H5ozaj,.privateChannels_u88IQl,.scroller_Bce46W) { background:transparent!important; }",
    // Discover has its own opaque panel. Keep its header and navigation states intact.
    "#app-mount :is(.sidebarList_pog62O,.container_GQJi50,.page_4Qm5zV,.shopScroll_4Qm5zV,.title_z_gUBg,.subtitleContainer_z_gUBg > .container_ybUK7Z,",
    "  .page_pog62O .container_ybUK7Z.themed_ybUK7Z,.chat_z_gUBg > .container_ybUK7Z,",
    "  .container_MG-lb3 .container_ybUK7Z,.title_MG-lb3,.header_xTP3zy,",
    "  .container_xTP3zy .container_ybUK7Z,.toolbar_rhYbEd,.container_rhYbEd .container_ybUK7Z) {",
    "  --mt-side-shade:linear-gradient(rgb(0 0 0 / 12%),rgb(0 0 0 / 12%));",
    "  background:var(--mt-side-shade),linear-gradient(var(--mt-blend-tint),var(--mt-blend-tint)),",
    "    var(--mt-side-shade),var(--mt-header-backdrop),var(--mt-tip-fill)!important;",
    "  background-attachment:fixed!important; background-size:cover!important; background-position:0 0!important;",
    "}",

    "#app-mount .headerBarInner_MG-lb3::after { background:none!important; }",

    // Picker lists and their sticky headers share a colour token. Keeping it
    // local avoids tinting emoji, sound buttons, GIFs or the selected tab.
    "#app-mount .chrome_6w6tje { --custom-expression-picker-list-background:color-mix(in srgb,var(--mt-tip-fill) 48%,var(--background-surface-higher))!important; }",

    // Only the neutral surfaces that paint over an already tinted parent.
    // These are static class selectors, with no mutation or scroll listeners.
    "#app-mount :is(",
    // Inbox, pinned messages, thread browser, search results and date filter.
    " .header_6bgemo,.messageGroupWrapper_6bgemo,.channelHeader_8ZcKCk,",
    " .container_c0tu5x,.header_c0tu5x,.searchBox_c0tu5x,.searchResult_N3Anbl,",
    " .resultsListContainer_TCJuwN,.calendarPicker_7yAVe6 .react-datepicker,",
    " .calendarPicker_7yAVe6 .react-datepicker__header,",
    // Expression picker shell, category rails, headers and command list.
    " .contentWrapper_58b0l2,.soundboardHeader_58b0l2,.picker_1lN7Eh,.header_WSRqCO,",
    " .header_rfDq2B,.container_rfDq2B,.header_-sZhZn,.header_vhuLMo,.categoryList_vhuLMo,",
    " .categoryList_JnZDUL,.categoryList_OqO3ZE,.wrapper_OqO3ZE,.categoryHeader_3dKq9h,",
    // Voice and stream details, role info, attachments and shortcuts.
    " .noiseCancellationPopout_9U6LUN,.root_2NnKyB,.scroller_Xa_Vtp,.scroller_4AnA42,",
    " .scroller_NbMTpy,.popoutContainer_f4FLXc,.popout_cCA_BL,.popoutHeaderContainer_cCA_BL,",
    " .attachPopout_7TM4SO,.mediaMosaicAltTextPopout_j9Vvzj,.keyboardShortcutsModal_jCEr5v,",
    // Other native cards with their own solid fill.
    " .guildSection_Gl3WZ2,",
    " .channelList__YOXq0,.header__YOXq0,.forumPost_MbQa-U,.mainPageScroller_IRnLy8",
    "):not(:where(button,[role=button],[role=switch],.bd-button)) { background-image:var(--mt-paint-soft)!important; }",
    "#app-mount .popover_81IzEA { background-color:var(--mt-tip-fill)!important; }",
    "#app-mount .caretIcon_81IzEA .caretFill_81IzEA { fill:var(--mt-tip-fill)!important; }"
].join("\n");

// Server pages have their own backgrounds, independent of chat and Settings.
// Keep Discord's fixed gradient layers and their position below the tint.
const serverSurfacesCSS = `
/* Keep media and split profile wrappers clear of the general dialog wash. */
#app-mount :is(.carouselModal_7QK1F9,.root_ZhNJfE),
#app-mount :is(.root__KoJTP,.modal_sg1OPw):has(.carouselModal_7QK1F9,.profileContentColumns_s3DB6Y) {
    background:transparent!important;
    box-shadow:none!important;
}
#app-mount .backdrop_C_WHpX:has(+ .layer_C_WHpX .carouselModal_7QK1F9) {
    background:rgb(0 0 0 / 72%)!important;
    opacity:1!important;
    backdrop-filter:none!important;
}
#app-mount .guilds_pog62O .childWrapper_JJ-hgR.childWrapperNoHoverBg_JJ-hgR {
    background:transparent!important;
}
/* Forward To | Remove the scroll fade directly under Search. */
#app-mount :is(.container_dvN-MP,[role="dialog"]):has(.search_yW5Dvc,.messageInput_yLOKc6,
    .destinationRow_yW5Dvc,.destinationRow_dhbHaH) .bodyControls_dvN-MP::after {
    content:none!important;
}
/* Scope the recipient tint reset to forwarding dialogs, not every scroller. */
#app-mount :is([role="dialog"],.container_dvN-MP,.root__KoJTP,.modal_sg1OPw):has(
    .messageInput_yLOKc6,.search_yW5Dvc,.destinationRow_yW5Dvc,.destinationRow_dhbHaH) {
    :is([role="menu"],[role="listbox"],[role="list"],[role="grid"],
        [data-list-id],.scrollerBase_JFqgFB,.content_JFqgFB,[class^="autocomplete_"]),
    .menu_M3qk4j::before {
        background:transparent!important;
        box-shadow:none!important;
    }
    :is(.destinationRow_yW5Dvc,.destinationRow_dhbHaH,[role="option"]) {
        background-image:none!important;
    }
}

/* Collectibles and Orbs redemption previews. Leave artwork layers and controls alone. */
#app-mount :is(.modalRoot_fEFP8r,.leftRail_xC7tSN,.chatPreview_5JXgdm,.nameplateRightPanePreviewContainer_5JXgdm) {
    background:var(--mt-paint-full),var(--mt-tip-fill)!important;
}
#app-mount .leftRail_xC7tSN .leftPreviewSlot_xC7tSN::after {
    background:linear-gradient(transparent,var(--mt-tip-fill))!important;
}
#app-mount .chatPreview_5JXgdm .mockInput_5JXgdm {
    background:var(--mt-paint-soft),color-mix(in srgb,var(--mt-tip-fill) 85%,black)!important;
}
/* The Nitro benefits card uses white lettering even in light mode. */
#app-mount .container_JTQ5Db {
    background:linear-gradient(180deg,#090911,color-mix(in srgb,var(--mt-tip-fill) 48%,black))!important;
}
#app-mount .modalRoot_fEFP8r[data-has-footer=true] > .modalContent_fEFP8r ~ * {
    --background-surface-high:var(--mt-tip-fill);
    --background-surface-higher:color-mix(in srgb,var(--mt-tip-fill) 90%,var(--text-default,white));
    --background-base-low:var(--background-surface-higher);
    --background-base-lower:var(--mt-tip-fill);
    --background-base-lowest:var(--mt-tip-fill);
    background-color:var(--mt-tip-fill)!important;
}

/* Inbox tabs and Orbs wallet. Keep the active tab and reward artwork native. */
#app-mount :is(.container_uTMZTY,.orbWalletContainer_hSuDqh) {
    --background-surface-high:var(--mt-tip-fill);
    --background-base-low:var(--mt-tip-fill);
    --background-base-lower:color-mix(in srgb,var(--mt-tip-fill) 85%,black);
    --background-base-lowest:color-mix(in srgb,var(--mt-tip-fill) 78%,black);
    --channeltextarea-background:var(--background-base-lower);
    background:var(--mt-paint-full),var(--mt-tip-fill)!important;
}
#app-mount .container_uTMZTY :is(.header_LSviKk,.messagesPopoutWrap_6bgemo,.messagesPopout_6bgemo) {
    background:transparent!important;
}
#app-mount :is(.orbWalletFooterSection_hSuDqh,.controls_LSviKk) :is(button,[role=button]):not(:hover,:active,[aria-pressed=true],[aria-expanded=true]) {
    background-image:var(--mt-paint-soft)!important;
}

/* Game Shop item preview. Keep the media pane and buttons native. */
#app-mount :is(.modalContent_gtEi_P,.infoContainer_gtEi_P,.mobileHeader_gtEi_P) {
    background:var(--mt-paint-full),var(--mt-tip-fill)!important;
}
#app-mount .infoContainerExclusive_gtEi_P.infoContainer_gtEi_P {
    background-image:radial-gradient(154% 141% at 0 0,color-mix(in srgb,var(--background-brand) 25%,transparent),transparent),var(--mt-paint-full)!important;
}
#app-mount .infoBottomSection_gtEi_P {
    background:var(--mt-paint-soft)!important;
}

/* Shop > Browse. The page and scroller share the fixed header backdrop. */
#app-mount .filterBar_sO1rm5 {
    background:transparent!important;
}
#app-mount :is(.filterOverlay_4Qm5zV,.products_CrBxko .productCardContainer_UGbKo5,
    .inventory_4Qm5zV .productCardContainer_UGbKo5) {
    background:var(--mt-paint-full),var(--mt-tip-fill)!important;
}
#app-mount :is(.products_CrBxko,.inventory_4Qm5zV) :is(.footerGradient_UGbKo5,.staticBundleFooterGradient_UGbKo5) {
    --background-base-lowest:var(--mt-tip-fill);
}
#app-mount .theme-light :is(.products_CrBxko,.inventory_4Qm5zV) :is(.footerGradient_UGbKo5,.staticBundleFooterGradient_UGbKo5),
.theme-light #app-mount :is(.products_CrBxko,.inventory_4Qm5zV) :is(.footerGradient_UGbKo5,.staticBundleFooterGradient_UGbKo5) {
    background:linear-gradient(to top,var(--mt-tip-fill),transparent 90%)!important;
}
#app-mount .filterBar_sO1rm5 .theme_sO1rm5:not(.themeToggled_sO1rm5,[aria-pressed=true],[aria-checked=true]),
#app-mount .controlsRightSide_4Qm5zV :is([role=combobox],button):not([aria-pressed=true],[aria-expanded=true]) {
    background-image:var(--mt-paint-soft)!important;
}

/* Game profile > Communities. Keep server artwork and selection indicators intact. */
#app-mount .container_WtnPzl:has(.scroller_zGFyZa) {
    --custom-top-nav-background:color-mix(in srgb,var(--mt-tip-fill) 90%,transparent);
}
#app-mount :is(.card_zGFyZa,.container_ySYCnn,.skeletonCard_zGFyZa,.skeletonListItem_zGFyZa) {
    background:var(--mt-paint-full),var(--mt-tip-fill)!important;
}
#app-mount :is(.card_zGFyZa,.container_ySYCnn):is(:hover,:focus-within) {
    --custom-game-profile-guild-icon-border-color:color-mix(in srgb,var(--mt-tip-fill) 88%,var(--text-default,white));
    background:var(--mt-paint-full),var(--custom-game-profile-guild-icon-border-color)!important;
}
#app-mount :is(.container_n6waMY,.container_u8H5i3) {
    background:var(--mt-paint-soft),var(--mt-tip-fill)!important;
}

/* Member list Activity cards share the panel palette. Leave game art alone. */
#app-mount .container_g7esM5 {
    background:var(--mt-paint-full),var(--mt-tip-fill)!important;
}
#app-mount .container_g7esM5:is(:hover,.selected_g7esM5) {
    background:var(--mt-paint-full),color-mix(in srgb,var(--mt-tip-fill) 88%,var(--text-default,white))!important;
}
#app-mount .container_g7esM5 .reply_g7esM5,
#app-mount .container_g7esM5:hover .additionalParticipantBadge_g7esM5 {
    background:var(--mt-tip-fill)!important;
}

#app-mount .members_86es0b .member_86es0b {
    background:var(--mt-paint-soft)!important;
}

/* Colour only the two default panels. Keep custom profile art and gradients. */
#app-mount .profileContentColumns_s3DB6Y :is(.profile_s3DB6Y,.container_y4ZEM5):not(
    .custom-user-profile-theme,.custom-user-profile-theme *,.user-profile-themed *,
    .user-profile-custom *) {
    background:var(--mt-paint-full),var(--mt-tip-fill)!important;
}
#app-mount .profileContentColumns_s3DB6Y .container_y4ZEM5:not(
    .custom-user-profile-theme *,.user-profile-themed *,.user-profile-custom *)::before {
    background:transparent!important;
}

/* Shop search can mount a listbox inside the popup. Paint the opaque
   shell once and leave the active suggestion's own highlight visible. */
:is(#app-mount,body) .suggestions_AV6l5m {
    background:var(--mt-tip-fill) !important;
}
:is(#app-mount,body) .suggestions_AV6l5m :is(.suggestionsList_AV6l5m,
    [role=listbox],.suggestionsHeader_AV6l5m) {
    background:transparent !important;
}
:is(#app-mount,body) .suggestions_AV6l5m .suggestion_AV6l5m:is(:hover,:active,[aria-selected=true]) {
    background-color:var(--background-mod-subtle,var(--interactive-background-hover)) !important;
}

/* The page fill must not overwrite the header on Channels & Roles. */
#app-mount :is(.container_xTP3zy,.pageBody_fTKmdS,.emptyPage_pHGfKY,
    .container_MG-lb3,.background_MG-lb3,.scroller_jkJlMe) {
    background:var(--mt-paint-full),var(--background-gradient-chat,var(--background-base-lower)) !important;
}
#app-mount :is(.container_rhYbEd,.contentContainer_rhYbEd) {
    background:var(--mt-paint-full),var(--background-gradient-lowest,var(--background-base-lower)) !important;
}
#app-mount .sidebarContainer_rhYbEd {
    background:var(--mt-paint-soft),var(--background-gradient-lower,var(--background-base-lower)) !important;
}

/* The rail's inner tree was painting over the album colour. Keep one
   full-height paint layer, including the space below the last folder. */
#app-mount .guilds_pog62O.wrapper_5dqHTG {
    background:linear-gradient(var(--mt-blend-tint),var(--mt-blend-tint)),
        rgb(0 0 0 / 12%) !important;
    mask-image:none !important;
}
#app-mount .guilds_pog62O :is(.tree_5dqHTG,.itemsContainer_5dqHTG,.scroller_5dqHTG) {
    background:transparent !important;
}
#app-mount .guilds_pog62O .bottomRailNotifCenterButton_5dqHTG::before {
    background:none !important;
}
#app-mount .guilds_pog62O :is(.circleIconButton_g8YUxD,.circleIconButton_1czW-w,
    .childWrapper_JJ-hgR:not(.childWrapperNoHoverBg_JJ-hgR)):not(:hover,.selected_g8YUxD,.selected_JJ-hgR *) {
    background-image:var(--mt-paint-full) !important;
}

/* Server Guide resource rows and the server summary have independent fills.
   Mix the summary's own surface tokens so its banner and logo stay intact. */
#app-mount :is(.row_Qo6EL-,.emptyContainer_Qo6EL-,.sidebarCardWrapper_MG-lb3,
    .action_THKl7E,.resourceChannel_MG-lb3) {
    background-image:var(--mt-paint-full) !important;
    box-shadow:none !important;
}
#app-mount .container_MG-lb3 {
    --mt-guide-base:var(--background-base-low,var(--mt-tip-fill));
    --mt-guide-high:var(--background-surface-high,var(--mt-tip-fill));
    --mt-guide-higher:var(--background-surface-higher,var(--mt-tip-fill));
}
#app-mount .sidebar_MG-lb3 {
    --background-base-low:color-mix(in srgb,var(--mt-guide-ink) var(--mt-card-strength),var(--mt-guide-base)) !important;
    --background-surface-high:color-mix(in srgb,var(--mt-guide-ink) var(--mt-card-strength),var(--mt-guide-high)) !important;
    --background-surface-higher:color-mix(in srgb,var(--mt-guide-ink) var(--mt-card-strength),var(--mt-guide-higher)) !important;
}
#app-mount .sidebar_MG-lb3 :is(.guildInviteContainer_fknPy8,.sidebarCard_MG-lb3) {
    background-color:var(--background-surface-higher) !important;
    box-shadow:none !important;
}

/* Members can reuse the chat shell without mounting chatContent. Restrict
   this fallback to the table view so ordinary channels keep their colour. */
#app-mount :is(.chat_z_gUBg,.container_z8gbfs):has(.mainTableContainer_-blG2T,.mainTableContainer_mg3aTC,.movedTable_mg3aTC) {
    background:var(--mt-paint-full),var(--background-gradient-chat,var(--background-base-lower)) !important;
}
#app-mount :is(.movedTable_mg3aTC,.noResultsContainer_mg3aTC,
    .otherRoles_DC2Jmc,.otherRoles_U5Umrb,.button_DC2Jmc:not(:hover,:active)) {
    background-image:var(--mt-paint-full) !important;
}

/* Use a uniform colour across each group of adjacent channel rows. */
#app-mount .channelRow_kU9idL {
    background-image:linear-gradient(var(--mt-frame),var(--mt-frame)) !important;
}
#app-mount :is(.prompt_pHGfKY,.profileCard_pHGfKY,.container_POHM-Y,
    .mainCard_BkGrJJ,.container_x1LvFB,.container_SOY5H6,
    .wrapper_ST_Y69,.searchBar_i16Ad0) {
    background-image:var(--mt-paint-full) !important;
    box-shadow:none !important;
}
/* Retain native checked borders, check marks, hover fills and boost progress. */
#app-mount .prompt_pHGfKY .optionButtonWrapper_87WSWY:not(.selected_87WSWY,[aria-checked=true]),
#app-mount :is(.contentPreview_x1LvFB,.textContentFooter_x1LvFB,.matchingPostsRow_BkGrJJ,
    .header_BkGrJJ,.container_hbPaoT,.descriptionContainer_hbPaoT) {
    background-image:var(--mt-paint-soft) !important;
}
#app-mount .levelsShadow_rhYbEd { box-shadow:none !important; }

/* Upcoming and live events can use a separate outer notice for the shadow. */
#app-mount :is(.card__wH91U,.channelNotice_hVh8FI,.sidebarList_pog62O .notice_Pf1o2k,
    .sidebarList_pog62O .noticeWrapper_Vg2yW0 > [class^="card_"],
    .sidebarList_pog62O .channelNotice_jOZ0iO,.sidebarList_pog62O .container_jOZ0iO) {
    background-image:var(--mt-paint-full) !important;
    box-shadow:none !important;
}
#app-mount :is(.sidebarList_pog62O .noticeWrapper_Vg2yW0,.sidebarList_pog62O .noticeWrapper_Vg2yW0 > div,
    .sidebarList_pog62O .notice_Pf1o2k,.card__wH91U,.channelNotice_hVh8FI) {
    box-shadow:none !important;
    filter:none !important;
}
#app-mount :is(.sidebarList_pog62O .noticeWrapper_Vg2yW0,.sidebarList_pog62O .notice_Pf1o2k,
    .card__wH91U,.channelNotice_hVh8FI)::after {
    box-shadow:none !important;
    background-image:none !important;
}
`;

// Settings reuses the same surface colours for cards, lists, headers and
// previews. Save their native values on the window, then tint just its
// content pane. Keep the sidebar, controls and profile themes independent.
function settingsCardsCSS(win, light) {
    const pane = "#app-mount " + win + " :is(.content_3Rvb29,.contentBody_3Rvb29,.contentRegion_jnk11m)";
    const surfaces = [
        ["background-base-lowest", 18, 83],
        ["background-base-lower", 23, 80],
        ["background-base-low", 30, 75],
        ["background-surface-high", 43, 66],
        ["background-surface-higher", 49, 61],
        ["background-surface-highest", 55, 56],
        ["card-background-default", 43, 66]
    ];
    const saved = [], tinted = [], restored = [];
    for (const [name, darkTone, lightTone] of surfaces) {
        const original = "var(--mt-native-" + name + ")";
        const tone = light ? lightTone : darkTone;
        saved.push("--mt-native-" + name + ":var(--" + name + ");");
        tinted.push("--" + name + ":color-mix(in srgb,hsl(var(--mt-card-hs) " +
            tone + "%) var(--mt-card-strength)," + original + ")!important;");
        restored.push("--" + name + ":" + original + ";");
    }
    return [
        "#app-mount " + win + " {" + saved.join("") + "}",
        pane + " {" + tinted.join("") + "}",
        pane + " :where(.bd-button,[class^='button_'],[class*=' button_'],[role=switch],[role=slider]," +
            ".user-profile-popout,.user-profile-modal-v2,.custom-user-profile-theme) {" + restored.join("") + "}"
    ].join("\n");
}

function leanLayoutCSS(light) {
    const canvas = light ? "#f5f5f7" : "#131320";
    const divider = light ? "6%" : "13%";
    const ink = light ? "0 0 0" : "255 255 255";
    const win = ":is(.modalContentInner__F9ieB,.standardSidebarView_jnk11m)";
    const profile = ":is(.user-profile-default,.user-profile-popout,.user-profile-modal,.user-profile-modal-v2,.user-profile-sidebar)";
    const normal = ":not(.custom-user-profile-theme,.custom-user-profile-theme *,.user-profile-themed,.user-profile-themed *,.user-profile-custom,.user-profile-custom *)";
    const panels = [".chatContent_z_gUBg",".guilds_pog62O",".members_86es0b",
        ".container_BkGrJJ",".bar_3zSH5d",".applicationStore_6U3jXZ","[class^='peopleColumn_']",
        "[class^='nowPlayingColumn_']","[class^='friendsEmpty_']","[class^='shop_']"];
    const list = ":is(aside,nav,.sidebar_cR4ic2,.sidebarRegion_jnk11m,.sidebar_jnk11m)";
    return [
        "#app-mount :is(" + panels.join(",") + ") { background-image:linear-gradient(var(--mt-blend-tint),var(--mt-blend-tint))!important; }",
        settingsCardsCSS(win, light),
        serverSurfacesCSS,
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
        "#app-mount :is([role=menu],[role=listbox]:where(:not(.suggestions_AV6l5m,.suggestions_AV6l5m *)),[popover],.bd-modal-root,[class^='emojiPicker_'],[class^='messagesPopoutWrap_'],[class^='autocomplete_'],[class^='expressionPicker_'],[class^='searchResultsWrap_']):not(.menu_M3qk4j,button,[role=button]) { background-image:var(--mt-paint-soft)!important; }",
        // The filters dropdown needs an opaque base even in a translucent custom theme.
        ":is(#app-mount,body) .container_cbVzxY.container_cbVzxY { background:var(--mt-paint-full)," + canvas + "!important; }",
        // Discord and ManaProfile share these tokens for badges, activities, roles,
        // mutuals and the outer @name chip. Keep inner text and layout wrappers clear.
        "#app-mount " + profile + normal + " {",
        "  --user-profile-overlay-background:color-mix(in srgb,var(--mt-profile-tint) 40%,rgb(" + ink + " / 12%))!important;",
        "  --user-profile-overlay-background-hover:color-mix(in srgb,var(--mt-profile-tint) 40%,rgb(" + ink + " / 22%))!important;",
        "}",
        "#app-mount " + profile + normal + ":not(.user-profile-modal-v2) > :is(.inner_P1YEjQ,[class^='inner_'],[class^='userProfileInner_'],[class^='userPopoutInner_'])" + normal + " { background-image:var(--mt-paint-full)!important; }",
        ":is(#app-mount,body) :is(.tooltip_3_v8qp,[role=tooltip],[class^='tooltip_']) { background:var(--mt-tip-fill)!important; }",
        ":is(#app-mount,body) :is(.tooltipPointer_3_v8qp,[class^='tooltipPointer_'],[class^='tooltipArrow_'],[class^='tooltipCaret_'],[data-popper-arrow],[data-floating-ui-arrow]) { color:var(--mt-tip-fill)!important; border-top-color:var(--mt-tip-fill)!important; fill:var(--mt-tip-fill)!important; }",
        ":is(#app-mount,body) :is(.tooltipPointer_3_v8qp,[class^='tooltipPointer_'],[class^='tooltipArrow_'],[class^='tooltipCaret_']) :is(path,polygon):not([fill=none]) { fill:var(--mt-tip-fill)!important; }"
    ].join("\n");
}

function indexRules(css) {
    // Split the simple targets out of mixed lists. Preserve :is() specificity
    // by repeating each class to match the longest class-only selector.
    return css.replace(/#app-mount :is\(([\s.\w,>-]+)\)(:not\(:where\(button,\[role=button\],\[role=switch\],\.bd-button\)\))?(?=\s*\{)/g,
        (original, items, tail = "") => {
            const names = items.split(",").map(s => s.trim());
            if (!names.every(s => /^(?:\.[\w-]+[\s>]*)+$/.test(s))) return original;
            const weight = Math.max(...names.map(s => s.split(".").length - 1));
            const complex = [], simple = [];
            for (const name of names) {
                if (/^\.[\w-]+$/.test(name)) simple.push(name.repeat(weight));
                else complex.push(name);
            }
            if (complex.length) simple.push(":is(" + complex.join(",") + ")");
            return simple.map(s => "#app-mount " + s + tail).join(",\n");
        });
}
module.exports = class MusicThemeBlend {
    running = false;
    generation = 0;
    strength = DEFAULT_STRENGTH;
    status = "Waiting for a Spotify or YouTube Music listening activity.";

    colours = new Map();
    sourceMemo = {};

    start() {
        if (this.running) return;
        this.running = true;
        const saved = BdApi.Data.load(NAME, "strength");
        this.strength = Number.isFinite(saved) ? clamp(saved, 0, 60) : DEFAULT_STRENGTH;
        this.themeObserver = new MutationObserver(() => {
            if (!this.running || !this.renderKey || !(this.preview || this.cover)) return;
            if (themeSignature() === this.themeFingerprint) return;
            clearTimeout(this.themeTimer);
            this.themeTimer = setTimeout(() => {
                this.themeTimer = null;
                if (this.running && this.renderKey && themeSignature() !== this.themeFingerprint)
                    this.render(true);
            }, 80);
        });
        for (const node of [document.documentElement, document.body, document.getElementById("app-mount")]) {
            if (node) this.themeObserver.observe(node, {attributeFilter: ["class", "style"]});
        }
        window.addEventListener("focus", this.onReturn);
        document.addEventListener("visibilitychange", this.onReturn);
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
        window.removeEventListener("focus", this.onReturn);
        document.removeEventListener("visibilitychange", this.onReturn);
        clearTimeout(this.returnTimer);
        this.checkPlayback = false;
        this.colours.clear();
        this.sourceMemo = {};
        this.pendingCover = null;
        this.sampleCanvas = null;
        this.clearStyles();
        this.themeObserver?.disconnect();
        this.themeObserver = null;
        clearTimeout(this.themeTimer);
        clearTimeout(this.endTimer);
        this.endTimer = null;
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

    // Blur never suspends new tracks. Reconcile a possible playback gap and
    // repair lost styles only when returning to the window.
    onReturn = () => {
        if (!this.running || document.hidden) return;
        clearTimeout(this.returnTimer);
        this.returnTimer = setTimeout(() => {
            if (!this.running || document.hidden || !document.hasFocus()) return;
            if (this.renderKey) {
                const mount = document.getElementById("app-mount");
                const style = mount && getComputedStyle(mount);
                if (!this.liveStyle?.isConnected || !style?.getPropertyValue("--mt-live-h") ||
                    !style.getPropertyValue("--mt-blend-tint") || !style.getPropertyValue("--mt-layout-ready")) {
                    this.clearStyles();
                    this.render(true);
                }
            }
            if (this.checkPlayback || (!this.cover && !this.controller && !this.pendingCover)) {
                this.checkPlayback = false;
                this.readPresence();
            }
        }, 60);
    };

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
            const urls = coverSources(activity, this.sourceMemo);
            if (urls === null) continue;
            found = true;
            if (urls.length) sources = urls;
        }
        if (!sources.length) {
            // An empty presence during a focus change is inconclusive. Keep
            // the current colour until playback can be checked on return.
            if ((this.cover || this.controller || this.pendingCover) && (document.hidden || !document.hasFocus())) {
                this.checkPlayback = true;
                return;
            }
            // Some players briefly drop the listening activity between tracks.
            // Keep the previous paint while waiting for the replacement event.
            this.pendingCover = null;
            if (this.controller) {
                this.generation++;
                this.controller.abort();
                this.controller = null;
                this.current = null;
            }
            const status = found ? "Player detected, but Discord supplied no usable cover or video link."
                : "Waiting for Spotify or YouTube Music.";
            if (this.endTimer) return;
            const finish = () => {
                this.endTimer = null;
                if (!this.running) return;
                if (this.cover && (document.hidden || !document.hasFocus())) {
                    this.checkPlayback = true;
                    return;
                }
                this.current = this.cover = null;
                this.retryAfter = 0;
                this.setStatus(status);
                if (!this.preview && this.renderKey) this.render();
            };
            if (this.renderKey && !this.preview) this.endTimer = setTimeout(finish, 450);
            else if (this.current || this.cover || this.status !== status) finish();
            return;
        }
        this.checkPlayback = false;
        if (this.endTimer) {
            clearTimeout(this.endTimer);
            this.endTimer = null;
        }
        const key = JSON.stringify(sources);
        if (this.pendingCover?.key === key ||
            (!this.pendingCover && key === this.current && (this.controller || (this.retryAfter ? Date.now() < this.retryAfter : this.cover)))) return;
        const cached = this.cachedColour(sources[0]);
        if (cached) {
            this.pendingCover = null;
            this.generation++;
            this.controller?.abort();
            this.controller = null;
            this.current = key;
            this.cover = cached;
            this.retryAfter = 0;
            this.setStatus("Using the saved cover colour.");
            this.render();
            return;
        }
        // Start only the latest request in a presence dispatch burst.
        // No delay or focus-based pause.
        const pending = this.pendingCover;
        this.pendingCover = {sources, key};
        if (this.controller) {
            this.generation++;
            this.controller.abort();
            this.controller = null;
            this.current = null;
        }
        if (!pending) queueMicrotask(() => {
            const latest = this.pendingCover;
            this.pendingCover = null;
            if (this.running && latest) this.loadCover(latest.sources, latest.key);
        });
    };

    cachedColour(url) {
        const entry = this.colours.get(url);
        if (!entry) return null;
        this.colours.delete(url);
        if (entry.expires <= Date.now()) return null;
        this.colours.set(url, entry);
        return entry.rgb;
    }

    rememberColour(url, rgb) {
        const immutable = /^https:\/\/(i\.scdn\.co\/image|i\.ytimg\.com\/vi)\//.test(url);
        this.colours.delete(url);
        this.colours.set(url, {rgb, expires: immutable ? Infinity : Date.now() + TEMP_COLOUR_TTL});
        if (this.colours.size > MAX_CACHED_COLOURS)
            this.colours.delete(this.colours.keys().next().value);
    }

    async loadCover(sources, key) {
        const id = ++this.generation;
        this.controller?.abort();
        this.current = key;
        // Keep the last working palette through failed reads and rapid skips.
        // A genuine playback stop still clears the palette in onPresence.
        let loaded = false;
        this.setStatus("Reading the artwork colour…");
        for (const url of sources) {
            const cached = this.cachedColour(url);
            if (cached) {
                this.cover = cached;
                loaded = true;
                this.retryAfter = 0;
                this.setStatus("Using the saved cover colour.");
                break;
            }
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
                const rgb = this.vibrantColor(bitmap);
                if (!rgb?.every(Number.isFinite) || Math.max(...rgb) <= 8) {
                    throw new Error("Empty artwork sample");
                }
                this.cover = rgb;
                loaded = true;
                // Cache the exact successful URL, even a fallback thumbnail.
                // Mutable URLs expire quickly; preference order is unchanged.
                this.rememberColour(url, rgb);
                this.retryAfter = 0;
                this.setStatus(url.startsWith("https://i.ytimg.com/vi/") ?
                    "Using the video thumbnail colour." : "Using the current cover colour.");
                break;
            } catch {
                if (!this.running || id !== this.generation) return;
            } finally {
                clearTimeout(timer);
                bitmap?.close();
                if (id === this.generation) this.controller = null;
            }
        }
        if (!this.running || id !== this.generation) return;
        if (!loaded) {
            this.retryAfter = Date.now() + 30000;
            this.setStatus(this.cover ? "Artwork unavailable. Keeping the last cover colour."
                : "Artwork unavailable. Discord's own colours are active.");
        }
        this.render();
    }

    clearStyles() {
        if (this.layoutLight !== undefined) BdApi.DOM.removeStyle(NAME);
        if (this.renderKey) BdApi.DOM.removeStyle(PALETTE);
        this.liveStyle?.remove();
        this.liveStyle = null;
        this.renderKey = this.layoutLight = this.backdrop = undefined;
        this.themeFingerprint = undefined;
    }

    writeLivePalette(hue, sat, tone) {
        const values = {"--mt-live-h": String(hue), "--mt-live-s": sat + "%", "--mt-live-l": tone + "%"};
        const declarations = Object.entries(values).map(([name,value]) => name + ":" + value + ";").join("");
        if (!this.liveStyle?.isConnected) {
            this.liveStyle = document.createElement("style");
            this.liveStyle.id = "MusicThemeBlend-live";
            this.liveStyle.textContent = ":root{}";
            document.head.append(this.liveStyle);
        }
        // Keep the stylesheet and its rule alive. A single CSSOM declaration
        // update avoids replacing the stylesheet or writing root inline styles.
        try {
            const rule = this.liveStyle.sheet?.cssRules[0];
            if (rule?.selectorText === ":root") {
                if (Object.entries(values).some(([name,value]) => rule.style.getPropertyValue(name) !== value))
                    rule.style.cssText = declarations;
                return;
            }
        } catch { /* CSSOM may be unavailable in some clients. */ }
        const text = ":root{" + declarations + "}";
        if (this.liveStyle.textContent !== text) this.liveStyle.textContent = text;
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

        const [h,s,l] = this.rgbToHsl(...rgb);
        const hue = Math.round(h);
        const sat = Math.round(Math.min(82, s));
        const tone = Math.round(clamp(l * 0.65, 24, 39));
        const key = [hue, sat, light ? 0 : tone, alpha, light].join(":");
        if (!force && this.renderKey === key) return;
        // Keep the stylesheet and all selectors stable across track changes.
        // Set only the three inputs to the existing colour expressions.
        // Discord can replace the root's inline style on focus changes.
        // Keep the palette independent of that attribute.
        this.writeLivePalette(hue, sat, tone);
        if (!force && this.renderKey && this.layoutLight === light && this.lastStrength === alpha) {
            this.renderKey = key;
            return;
        }
        this.lastStrength = alpha;
        const colour = (offset, level, opacity) =>
            "hsl(calc(var(--mt-live-h) + " + offset + ") var(--mt-live-s) " + (typeof level === "number" ? level + "%" : level) + " / " + opacity + "%)";
        const frame = colour(0, light ? "74%" : "var(--mt-live-l)", alpha);
        const wash = "linear-gradient(155deg, " + colour(-12, light ? "79%" : "calc(var(--mt-live-l) + 6%)", alpha) + ", " +
            colour(12, light ? "70%" : "calc(var(--mt-live-l) - 5%)", alpha) + ")";

        // The selectors do not depend on the artwork. Install them once per
        // light/dark mode. Only the small palette changes between songs.
        const newLayout = this.layoutLight !== light;
        if (newLayout && this.layoutLight !== undefined) BdApi.DOM.removeStyle(NAME);
        if (this.renderKey) BdApi.DOM.removeStyle(PALETTE);
        // Reuse the native backdrop on track and slider changes. The theme observer
        // forces a fresh read when Discord changes its theme or background.
        if (force || newLayout || !this.backdrop) {
            this.backdrop = backdropRules("var(--mt-paint-full)");
        }
        const panelAlpha = this.backdrop.hasGradient ? Math.round(alpha * 0.48 * 100) / 100 : alpha;
        const tint = colour(0, light ? "73%" : "var(--mt-live-l)", panelAlpha);
        const palette = [
            "#app-mount { --mt-blend-tint: " + tint + "; --mt-frame: " + frame + "; }",
            "#app-mount { --mt-card-hs:var(--mt-live-h) var(--mt-live-s); --mt-card-strength:" + alpha + "%; }",
            ...this.backdrop.rules, paletteCSS(wash, colour, light, alpha), leanPalette(colour, light, alpha)
        ];
        BdApi.DOM.addStyle(PALETTE, palette.join("\n"));
        this.renderKey = key;
        if (newLayout) {
            BdApi.DOM.addStyle(NAME, "#app-mount{--mt-layout-ready:1}\n" + indexRules(leanLayoutCSS(light) + "\n" + componentDetailsCSS));
            this.layoutLight = light;
        }
        this.themeFingerprint = themeSignature();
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
        panel.append(label, row, button);
        this.setStatus(this.status);
        this.render();
        return panel;
    }

    // Colour clustering adapted from the supplied MusicTheme plugin.
    vibrantColor(img, k = 4, maxIterations = 5, sampleSize = 1024) {
        const canvas = this.sampleCanvas ??= document.createElement("canvas");

        const scale = Math.min(1, Math.sqrt(sampleSize / (img.width * img.height)));
        const width = Math.max(1, Math.floor(img.width * scale));
        const height = Math.max(1, Math.floor(img.height * scale));
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;

        const ctx = canvas.getContext("2d", {willReadFrequently: true});
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;

        // Keep indices into the canvas instead of allocating an RGB array
        // per pixel. Retain the same sample order, weights and tie-breaking.
        const pixels = new Uint32Array(data.length / 4);
        const scores = new Float64Array(pixels.length);
        let count = 0, fallback = 0;
        for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] < 125) continue;
            const hi = Math.max(data[i], data[i + 1], data[i + 2]);
            const lo = Math.min(data[i], data[i + 1], data[i + 2]);
            const sum = hi + lo;
            const lightness = sum * (50 / 255);
            const saturation = hi === lo ? 0 : (hi - lo) * 100 / Math.min(sum, 510 - sum);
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
        const assignments = new Uint8Array(count);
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
