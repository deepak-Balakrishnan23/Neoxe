//! A prototype as one self-contained HTML file (#2886): every visible top-level frame of a page as
//! embedded images with a small player. It opens from a local or network folder in any browser,
//! offline. Tall screens scroll like a web page; clicks navigate, go back, open web links and
//! scroll to layers; "After delay" moves on by itself; interactive components (Change to) play
//! their variants in place. Screens change through the browser history, so its back and forward
//! buttons and the "Back" action walk the screens shown.

use std::collections::{BTreeSet, HashMap};
use std::fmt::Write as _;

use neoxe_doc::proto::{Action, Interaction, Overflow, Transition, Trigger};
use neoxe_geom::Rect;

use super::*;
use crate::dev::codegen::html::attr_escape;

/// Longest image side a browser decodes everywhere.
const MAX_SIDE: f64 = 8192.0;
/// Most pixels one screen's images hold: big screens export below 2x rather than as huge files.
const MAX_PIXELS: f64 = 48_000_000.0;
/// Image tiles are at most this many pixels high.
const TILE_PX: f64 = 4096.0;
/// Most variants one interactive component plays.
const MAX_STATES: usize = 16;

/// The player: `go` shows a screen (a history entry each), `state` shows an interactive
/// component's variant, `[data-after]` fires after its delay while its screen (and state) shows.
const PLAYER: &str = r#"(()=>{const S=[...document.querySelectorAll('.s')];let cur=-1,timers=[];
const clear=()=>{timers.forEach(clearTimeout);timers=[]};
function arm(el){if(!el||!el.dataset.after)return;const t=setTimeout(()=>run(el.dataset.do,el),+el.dataset.after);timers.push(t)}
function show(i,ms,push){if(!S[i])return;clear();if(S[cur])S[cur].classList.remove('on');cur=i;const s=S[i];
s.style.animationDuration=(ms||0)+'ms';s.classList.add('on');scrollTo(0,0);
if(push)history.pushState({i,d:(history.state&&history.state.d||0)+1},'');else history.replaceState({i,d:history.state&&history.state.d||0},'');
arm(s);s.querySelectorAll('.c').forEach(c=>{const st=c.children[+c.dataset.cur];arm(st)})}
function state(c,j,ms){const st=c.children;if(!st[j])return;st[+c.dataset.cur].classList.remove('on');c.dataset.cur=j;
[...st].forEach(x=>x.style.transitionDuration=(ms||0)+'ms');st[j].classList.add('on');arm(st[j])}
function run(d,el){if(!d)return;const [k,a,b,c]=d.split(':');
if(k==='go')show(+a,+b,true);else if(k==='back'){if(history.state&&history.state.d>0)history.back()}
else if(k==='scroll'){const s=S[cur];scrollTo({top:s.offsetTop+(+a)*s.offsetHeight,behavior:+b?'smooth':'auto'})}
else if(k==='state'){const comp=S[cur].querySelector('.c[data-i="'+a+'"]');if(comp)state(comp,+b,+c)}}
addEventListener('popstate',e=>{if(e.state&&S[e.state.i])show(e.state.i,0,false)});
document.addEventListener('click',e=>{const h=e.target.closest('a.h[data-do]');if(h){e.preventDefault();if(!h.dataset.on)run(h.dataset.do,h)}});
document.addEventListener('mouseover',e=>{const h=e.target.closest('a.h[data-on]');if(h&&!h.contains(e.relatedTarget)){const c=h.closest('.c');h._back=c&&c.dataset.cur;run(h.dataset.do,h)}});
document.addEventListener('mouseout',e=>{const h=e.target.closest('a.h[data-on="hover"]');if(h&&!h.contains(e.relatedTarget)&&h._back!=null){const c=h.closest('.c');if(c)state(c,+h._back,0)}});
const m=/^#s(\d+)$/.exec(location.hash);show(m&&S[+m[1]]?+m[1]:+document.body.dataset.start,0,false)})()"#;

/// What a hotspot or a timer does in the exported page.
enum Link {
    Screen(usize, u32),
    Back,
    Url { url: String, new_tab: bool },
    /// Scroll the screen to this share of its height.
    Scroll(f64, bool),
    /// Show variant `state` of interactive component `comp`, fading over `ms`.
    State { comp: usize, state: usize, ms: u32 },
}

impl Link {
    fn data(&self) -> String {
        match self {
            Link::Screen(j, ms) => format!("go:{j}:{ms}"),
            Link::Back => "back".into(),
            Link::Url { .. } => String::new(),
            Link::Scroll(f, smooth) => format!("scroll:{f:.5}:{}", u8::from(*smooth)),
            Link::State { comp, state, ms } => format!("state:{comp}:{state}:{ms}"),
        }
    }
}

/// When a hotspot acts.
#[derive(Clone, Copy, PartialEq)]
enum On {
    Click,
    /// While the pointer is over it (it changes back after).
    Hover,
    Enter,
}

/// One interactive component in a screen: the instance, the area its variants show in, and each
/// variant's document.
struct Comp {
    inst: NodeId,
    area: Rect,
    states: Vec<(NodeId, Document)>,
}

/// What every screen and component link resolves against.
struct Ctx<'a> {
    index: &'a HashMap<NodeId, usize>,
    /// The screen's frame and its bounds.
    frame: NodeId,
    area: Rect,
    comps: &'a [Comp],
}

/// The HTML for every visible top-level frame of `page`, starting at its first flow (else its first
/// frame), and what the export left out. Errors when the page has no visible frames.
fn prototype_html(doc: &Document, page: NodeId) -> Result<(String, usize, Vec<String>)> {
    let cmd = "file.exportPrototypeHtml";
    let mut doc = doc.in_srgb().into_owned();
    // Instances play their main component's interactions, as in the player.
    crate::proto_run::play_interactions(&mut doc);
    doc.take_dirty();
    // Zero-size frames have no image, so they are not screens: nothing may start on or link to them.
    // A component set is where variants live, not a screen.
    let frames: Vec<(NodeId, Rect)> = doc
        .top_frames(page)
        .into_iter()
        .filter(|f| !doc.node(*f).is_some_and(|n| matches!(n.kind, NodeKind::ComponentSet { .. })))
        .filter(|f| std::iter::once(*f).chain(doc.ancestors(*f)).all(|a| doc.node(a).is_some_and(|n| n.visible)))
        .filter_map(|f| doc.world_bounds(f).filter(|b| b.width() > 0.0 && b.height() > 0.0).map(|b| (f, b)))
        .collect();
    if frames.is_empty() {
        return Err(EngineError::Disabled(cmd.into(), "the page has no visible frames with a size".into()));
    }
    let index: HashMap<NodeId, usize> = frames.iter().enumerate().map(|(i, (f, _))| (*f, i)).collect();
    let (background, flows) = match &doc.get(page)?.kind {
        NodeKind::Page { prototype, flows, .. } => (prototype.background, flows.clone()),
        _ => return Err(bad(cmd, "`page` is not a page")),
    };
    let start = flows.iter().find_map(|f| doc.top_level_frame(f.start).and_then(|t| index.get(&t).copied())).unwrap_or(0);
    let mut left_out = BTreeSet::new();
    let mut body = String::new();
    for (i, &(frame, area)) in frames.iter().enumerate() {
        let subtree = doc.subtree(frame);
        if subtree.iter().any(|n| doc.node(*n).is_some_and(|n| n.overflow != Overflow::None && n.id != frame)) {
            left_out.insert("scrolling inside a screen (the screen scrolls as a whole)".into());
        }
        if subtree.iter().any(|n| doc.node(*n).is_some_and(|n| !n.motion.is_empty())) {
            left_out.insert("motion timelines (shown at their start; export them with File ▸ Export animation)".into());
        }
        let scale = (MAX_PIXELS / (area.width() * area.height())).sqrt().min(2.0).min(MAX_SIDE / area.width());
        let comps = interactive_components(&doc, frame, &mut left_out);
        let ctx = Ctx { index: &index, frame, area, comps: &comps };
        let name = attr_escape(&doc.get(frame)?.name);
        let mut s = format!("<section class=\"s\" id=\"s{i}\" aria-label=\"{name}\" style=\"width:min({:.2}px,100vw)\"", area.width());
        // The screen's own timer: its first "After delay".
        if let Some((ms, link)) = timer(&doc, frame, &ctx, &mut left_out) {
            let _ = write!(s, " data-after=\"{ms}\" data-do=\"{}\"", link.data());
        }
        s.push('>');
        let mut y = area.y0;
        let rows = TILE_PX / scale;
        while y < area.y1 - 1e-6 {
            let tile = Rect::new(area.x0, y, area.x1, (y + rows).min(area.y1));
            let pix = neoxe_render::render_area(&doc, &[frame], tile, scale).ok_or_else(|| EngineError::Other("the screen couldn't be drawn".into()))?;
            let _ = write!(s, "<img alt=\"\" src=\"{}\">", image_uri(&pix)?);
            y = tile.y1;
        }
        let inside_comp = |n: NodeId| comps.iter().any(|c| n == c.inst || doc.ancestors(n).contains(&c.inst));
        for (node, r) in crate::proto_run::hotspots(&doc, frame) {
            if inside_comp(node) {
                continue;
            }
            hotspot(&mut s, &doc, node, r, area, &ctx, &mut left_out)?;
        }
        for (k, c) in comps.iter().enumerate() {
            let pct = |v: f64, of: f64| v / of * 100.0;
            let _ = write!(
                s,
                "<div class=\"c\" data-i=\"{k}\" data-cur=\"0\" style=\"left:{:.4}%;top:{:.4}%;width:{:.4}%;height:{:.4}%\">",
                pct(c.area.x0 - area.x0, area.width()),
                pct(c.area.y0 - area.y0, area.height()),
                pct(c.area.width(), area.width()),
                pct(c.area.height(), area.height())
            );
            for (j, (_, d)) in c.states.iter().enumerate() {
                let pix = neoxe_render::render_area(d, &[frame], c.area, scale).ok_or_else(|| EngineError::Other("a component state couldn't be drawn".into()))?;
                let mut st = format!("<div class=\"st{}\"", if j == 0 { " on" } else { "" });
                if let Some((ms, link)) = timer(d, c.inst, &ctx, &mut left_out) {
                    let _ = write!(st, " data-after=\"{ms}\" data-do=\"{}\"", link.data());
                }
                let _ = write!(st, "><img alt=\"\" src=\"{}\">", image_uri(&pix)?);
                for (node, r) in crate::proto_run::hotspots(d, frame) {
                    if node == c.inst || d.ancestors(node).contains(&c.inst) {
                        hotspot(&mut st, d, node, r, c.area, &ctx, &mut left_out)?;
                    }
                }
                st.push_str("</div>");
                s.push_str(&st);
            }
            s.push_str("</div>");
        }
        s.push_str("</section>");
        body.push_str(&s);
    }
    let html = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>{}</title><style>\
         html,body{{margin:0}}body{{min-height:100vh;display:flex;align-items:safe center;justify-content:center;background:{}}}\
         .s{{display:none;position:relative;flex:none}}.s.on{{display:block;animation:in ease both}}@keyframes in{{from{{opacity:0}}}}\
         .s>img{{display:block;width:100%}}.h{{position:absolute;cursor:pointer}}.h:focus-visible{{outline:2px solid #0d99ff;outline-offset:2px}}\
         .c{{position:absolute}}.st{{position:absolute;inset:0;opacity:0;pointer-events:none;transition:opacity ease}}.st.on{{opacity:1;pointer-events:auto}}\
         .st>img{{display:block;width:100%;height:100%}}\
         </style></head><body data-start=\"{start}\">{body}<script>{PLAYER}</script></body></html>",
        attr_escape(&doc.name),
        background.to_css_hex()
    );
    Ok((html, frames.len(), left_out.into_iter().collect()))
}

/// The image as a data URI: JPEG when it has no transparency (much smaller), else PNG.
fn image_uri(p: &neoxe_render::Pixmap) -> Result<String> {
    use base64::Engine as _;
    let opaque = p.pixels().iter().all(|c| c.alpha() == 255);
    let (mime, bytes) = if opaque {
        ("image/jpeg", neoxe_render::encode_jpeg(p, neoxe_color::Color::WHITE, 88))
    } else {
        ("image/png", neoxe_render::encode_png(p))
    };
    let bytes = bytes.map_err(EngineError::Other)?;
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// Write one hotspot of `node` (bounds `r`) over `within`.
fn hotspot(out: &mut String, doc: &Document, node: NodeId, r: Rect, within: Rect, ctx: &Ctx, left_out: &mut BTreeSet<String>) -> Result<()> {
    let Some((link, on)) = link_of(doc, node, ctx, left_out) else { return Ok(()) };
    let pct = |v: f64, of: f64| v / of * 100.0;
    let (href, target) = match &link {
        Link::Url { url, new_tab } => (attr_escape(url), if *new_tab { " target=\"_blank\" rel=\"noopener noreferrer\"" } else { "" }),
        _ => ("#".to_string(), ""),
    };
    let data = match &link {
        Link::Url { .. } => String::new(),
        l => format!(" data-do=\"{}\"", l.data()),
    };
    let on = match on {
        On::Click => "",
        On::Hover => " data-on=\"hover\"",
        On::Enter => " data-on=\"enter\"",
    };
    let _ = write!(
        out,
        "<a class=\"h\" href=\"{href}\"{target}{data}{on} aria-label=\"{}\" style=\"left:{:.4}%;top:{:.4}%;width:{:.4}%;height:{:.4}%\"></a>",
        attr_escape(&doc.get(node)?.name),
        pct(r.x0 - within.x0, within.width()),
        pct(r.y0 - within.y0, within.height()),
        pct(r.width(), within.width()),
        pct(r.height(), within.height())
    );
    Ok(())
}

/// The instances of `frame` that "Change to" acts on, each with every variant it can reach (the
/// one it shows first). One inside another plays only as the outer one's look.
fn interactive_components(doc: &Document, frame: NodeId, left_out: &mut BTreeSet<String>) -> Vec<Comp> {
    let mut targets: Vec<NodeId> = Vec::new();
    for (node, _) in crate::proto_run::hotspots(doc, frame) {
        for it in doc.node(node).map(|n| n.interactions.as_slice()).unwrap_or_default() {
            for a in &it.actions {
                if let Action::ChangeTo { dest } = a
                    && let Some(t) = crate::proto_run::change_to_target(doc, node, *dest)
                    && !targets.contains(&t)
                {
                    targets.push(t);
                }
            }
        }
    }
    let nested: Vec<NodeId> = targets.iter().copied().filter(|t| doc.ancestors(*t).iter().any(|a| targets.contains(a))).collect();
    if !nested.is_empty() {
        left_out.insert("interactive components inside interactive components (the outer one plays)".into());
    }
    targets
        .into_iter()
        .filter(|t| !nested.contains(t))
        .filter_map(|inst| {
            let NodeKind::Instance { component, .. } = doc.node(inst)?.kind else { return None };
            let mut states: Vec<(NodeId, Document)> = vec![(component, doc.clone())];
            let mut at = 0;
            while at < states.len() {
                for dest in change_dests(&states[at].1, inst) {
                    if states.iter().any(|(v, _)| *v == dest) || !doc.contains(dest) {
                        continue;
                    }
                    if states.len() == MAX_STATES {
                        left_out.insert(format!("variants past the first {MAX_STATES} of an interactive component"));
                        continue;
                    }
                    let mut d = states[at].1.clone();
                    let before = d.clone();
                    if let Some(n) = d.node_mut(inst)
                        && let NodeKind::Instance { component, .. } = &mut n.kind
                    {
                        *component = dest;
                    }
                    crate::normalize(&mut d, &before);
                    // The instance now plays the interactions of the variant it shows.
                    crate::proto_run::play_interactions(&mut d);
                    states.push((dest, d));
                }
                at += 1;
            }
            let area = states.iter().filter_map(|(_, d)| d.world_bounds(inst)).reduce(|a, b| a.union(b))?;
            Some(Comp { inst, area, states })
        })
        .collect()
}

/// The variants "Change to" interactions inside instance `inst` (itself included) switch it to.
fn change_dests(doc: &Document, inst: NodeId) -> Vec<NodeId> {
    let mut out = Vec::new();
    for n in doc.subtree(inst) {
        for it in doc.node(n).map(|n| n.interactions.as_slice()).unwrap_or_default() {
            for a in &it.actions {
                if let Action::ChangeTo { dest } = a
                    && crate::proto_run::change_to_target(doc, n, *dest) == Some(inst)
                    && !out.contains(dest)
                {
                    out.push(*dest);
                }
            }
        }
    }
    out
}

/// `node`'s first "After delay" that the page can play, with its delay in ms.
fn timer(doc: &Document, node: NodeId, ctx: &Ctx, left_out: &mut BTreeSet<String>) -> Option<(u32, Link)> {
    doc.node(node)?.interactions.iter().find_map(|it| match it.trigger {
        Trigger::AfterDelay { ms } => first_link(doc, node, it, ctx, left_out).map(|l| (ms, l)),
        _ => None,
    })
}

/// The link a hotspot makes and when: its first click (or hover) interaction's first action the
/// page can play. What it can't play goes into `left_out`.
fn link_of(doc: &Document, node: NodeId, ctx: &Ctx, left_out: &mut BTreeSet<String>) -> Option<(Link, On)> {
    let mut link = None;
    for it in &doc.node(node)?.interactions {
        let on = match it.trigger {
            Trigger::OnClick | Trigger::MouseDown | Trigger::MouseUp => On::Click,
            Trigger::OnHover => On::Hover,
            Trigger::MouseEnter => On::Enter,
            // Played as the screen's or the component state's timer.
            Trigger::AfterDelay { .. } => continue,
            ref t => {
                left_out.insert(format!("\u{201c}{}\u{201d} interactions", trigger_kind(t)));
                continue;
            }
        };
        if it.delay_secs() > 0.0 {
            left_out.insert("delays (links act at once)".into());
        }
        let Some(found) = first_link(doc, node, it, ctx, left_out) else { continue };
        if on != On::Click && !matches!(found, Link::State { .. }) {
            left_out.insert("hover interactions other than Change to".into());
            continue;
        }
        if link.is_some() {
            left_out.insert("a layer's interactions after its first".into());
            continue;
        }
        link = Some((found, on));
    }
    link
}

/// The first action of `it` (on `node`) the page can play.
fn first_link(doc: &Document, node: NodeId, it: &Interaction, ctx: &Ctx, left_out: &mut BTreeSet<String>) -> Option<Link> {
    let ms = match it.transition {
        Transition::Instant => 0,
        Transition::Dissolve => it.duration_ms,
        _ => {
            left_out.insert("smart animate and move transitions (they play as a dissolve)".into());
            it.duration_ms
        }
    };
    let mut link = None;
    for a in &it.actions {
        let found = match a {
            Action::Navigate { dest, .. } => {
                if doc.node(*dest).is_some_and(|n| matches!(n.kind, NodeKind::Section { .. })) {
                    left_out.insert("returning to a section's last shown frame (links open its first)".into());
                }
                match crate::proto_run::navigate_target(doc, *dest, &HashMap::new()).and_then(|f| ctx.index.get(&f)) {
                    Some(j) => Some(Link::Screen(*j, ms)),
                    None => {
                        left_out.insert("links to frames on other pages or hidden frames".into());
                        None
                    }
                }
            }
            Action::Back => Some(Link::Back),
            Action::OpenUrl { url, new_tab } if is_web_link(url) => Some(Link::Url { url: url.clone(), new_tab: *new_tab }),
            Action::OpenUrl { .. } => {
                left_out.insert("links that aren't http, https or mailto".into());
                None
            }
            Action::ScrollTo { dest, offset } => match doc.world_bounds(*dest) {
                Some(b) if doc.top_level_frame(*dest) == Some(ctx.frame) => {
                    Some(Link::Scroll(((b.y0 - offset[1] - ctx.area.y0) / ctx.area.height()).clamp(0.0, 1.0), it.transition != Transition::Instant || it.duration_ms > 0))
                }
                _ => {
                    left_out.insert("scrolling to layers in other screens".into());
                    None
                }
            },
            Action::ChangeTo { dest } => {
                let inst = crate::proto_run::change_to_target(doc, node, *dest);
                let found = ctx.comps.iter().enumerate().find(|(_, c)| Some(c.inst) == inst).and_then(|(k, c)| {
                    c.states.iter().position(|(v, _)| v == dest).map(|state| Link::State { comp: k, state, ms })
                });
                if found.is_none() {
                    left_out.insert("change to (interactive components) inside other interactive components".into());
                }
                found
            }
            other => {
                left_out.insert(action_kind(other).into());
                None
            }
        };
        match (&link, found) {
            (None, found) => link = found,
            (Some(_), Some(_)) => {
                left_out.insert("an interaction's actions after its first".into());
            }
            (Some(_), None) => {}
        }
    }
    link
}

/// Only links a browser opens as a page or mail: never `javascript:` or `file:` from a document.
fn is_web_link(url: &str) -> bool {
    let u = url.trim().to_ascii_lowercase();
    ["http://", "https://", "mailto:"].iter().any(|p| u.starts_with(p))
}

fn trigger_kind(t: &Trigger) -> &'static str {
    match t {
        Trigger::OnHover => "While hovering",
        Trigger::OnPress => "While pressing",
        Trigger::OnDrag => "On drag",
        Trigger::MouseEnter => "Mouse enter",
        Trigger::MouseLeave => "Mouse leave",
        Trigger::AfterDelay { .. } => "After delay",
        Trigger::KeyPress { .. } => "Key/Gamepad",
        Trigger::OnClick | Trigger::MouseDown | Trigger::MouseUp => "On click",
    }
}

fn action_kind(a: &Action) -> &'static str {
    match a {
        Action::OpenOverlay { .. } | Action::SwapOverlay { .. } | Action::CloseOverlay => "overlays",
        Action::SetVariable { .. } | Action::SetVariableMode { .. } | Action::Conditional { .. } => "variables and conditionals",
        Action::ScrollTo { .. } | Action::ChangeTo { .. } | Action::Navigate { .. } | Action::Back | Action::OpenUrl { .. } => "links",
    }
}

/// `file.exportPrototypeHtml`: the page's prototype as one HTML file.
pub(super) fn export_prototype_html(s: &mut Session, p: &Value) -> Result<Value> {
    let doc = s.doc()?;
    let page = match id(p, "page") {
        Some(pg) if doc.node(pg).is_some_and(Node::is_page) => pg,
        Some(_) => return Err(bad("file.exportPrototypeHtml", "`page` is not a page")),
        None => s.page()?,
    };
    let (html, frames, left_out) = prototype_html(doc, page)?;
    let warnings: Vec<String> = left_out.iter().map(|w| format!("left out: {w}")).collect();
    match string(p, "path") {
        Some(path) => {
            write(&path, html.as_bytes())?;
            Ok(json!({"path": path, "bytes": html.len(), "frames": frames, "warnings": warnings}))
        }
        None => {
            use base64::Engine as _;
            Ok(json!({"format": "html", "frames": frames, "warnings": warnings, "data": base64::engine::general_purpose::STANDARD.encode(&html)}))
        }
    }
}
