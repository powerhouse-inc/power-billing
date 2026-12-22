/**
 * Lets each drive app be installed (browser menu, address bar) as an app of its
 * own: its name, its icon, opening on its drive.
 *
 * Connect serves one web app manifest for the whole site, so every drive on it
 * installed as "Powerhouse Connect". A site can hold several installed apps as
 * long as each manifest has its own `id` and `start_url`, and every drive has a
 * URL of its own (`/d/<drive>`). So while a drive is open, this puts a manifest
 * for that drive in the page, and takes it out again when the drive closes.
 *
 * One runner per page covers every drive app in that Connect, whichever package
 * brought it: the apps share the site, and Connect has no hook for this. Several
 * packages carry a copy of this file (Knowledge Vault, Power BD, Atelier, Grant
 * Management); the first one to start runs, and the others hand it their app's
 * details. Keep the copies the same. Once Connect does it itself, delete them.
 *
 * Two manifest links are in the page at once, on purpose. The browser reads the
 * first link whose `rel` contains `manifest`, which is ours. Connect re-attaches
 * its own link whenever a package or its service worker changes, and finds it by
 * the exact value `rel="manifest"`; ours carries a second token, so Connect
 * never rewrites it (it would break the blob URL).
 */
import {
  ensurePHStore,
  subscribePHStore,
} from "@powerhousedao/reactor-browser";

const LINK_TOKEN = "ph-drive-app";
const CONNECT_LINK = 'link[rel="manifest"]';
/** Chromium asks for at least 144 px; these are the two sizes it recommends. */
const ICON_SIZES = [192, 512];

export type InstallableDrive = {
  header: { id: string; name?: string; meta?: { preferredEditor?: string } };
  state?: { global?: { name?: string; icon?: string | null } };
};
export type DriveApp = { config: { id: string; name: string } };
export type ManifestIcon = { src: string; sizes: string; type: string };

/** What a package says about its own app, where the drive's details don't do. */
export type AppDetails = {
  /** The installed name, instead of the app module's. */
  name?: string;
  /** Loads an image to draw the icons from, instead of the drive's icon. */
  icon?: () => Promise<string>;
};

/** What an installed app is made from; null when the open drive has no app. */
export type InstallableApp = {
  appId: string;
  driveId: string;
  name: string;
  /** The drive's URL, the base path included, without the open document. */
  url: string;
  /** The image to draw the icons from; null uses Connect's icons. */
  icon: string | null;
};

/** The URL of the drive open at `href`, or null on any other page. */
export function driveUrlOf(href: string): string | null {
  const url = new URL(href);
  const path = /^.*?\/d\/[^/]+/.exec(url.pathname)?.[0];
  return path ? url.origin + path : null;
}

/**
 * The app the open drive installs as. It is named after its drive app, or after
 * the drive when several drives here open in the same app: two installed apps
 * called "Billing" could not be told apart.
 */
export function installableApp(
  driveId: string | undefined,
  drives: readonly InstallableDrive[],
  apps: readonly DriveApp[],
  href: string,
  details: ReadonlyMap<string, AppDetails> = new Map(),
): InstallableApp | null {
  const drive = drives.find((d) => d.header.id === driveId);
  const appId = drive?.header.meta?.preferredEditor;
  const app = apps.find((a) => a.config.id === appId);
  const url = driveUrlOf(href);
  if (!drive || !appId || !app || !url) return null;
  const shared =
    drives.filter((d) => d.header.meta?.preferredEditor === appId).length > 1;
  const driveName = drive.header.name || drive.state?.global?.name;
  return {
    appId,
    driveId: drive.header.id,
    name: (shared && driveName) || details.get(appId)?.name || app.config.name,
    url,
    icon: drive.state?.global?.icon || null,
  };
}

/** The web app manifest for `app`. Its id survives a rename of the drive's URL. */
export function manifestOf(app: InstallableApp, icons: ManifestIcon[]) {
  return {
    id: `${new URL(app.url).origin}/d/${app.driveId}`,
    name: app.name,
    short_name: app.name,
    start_url: app.url,
    scope: app.url,
    display: "standalone",
    icons,
  };
}

/**
 * `src` as square PNGs. Drives carry SVGs and small bitmaps, and browsers differ
 * in which of those they accept for an installed app; PNG works in all of them.
 */
async function drawIcons(src: string): Promise<ManifestIcon[]> {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = src;
  await image.decode();
  return ICON_SIZES.map((size) => {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    // An SVG without a size of its own reports 0: it fills the square.
    const width = image.naturalWidth || size;
    const height = image.naturalHeight || size;
    const scale = Math.min(size / width, size / height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no 2d canvas");
    context.drawImage(
      image,
      (size - width * scale) / 2,
      (size - height * scale) / 2,
      width * scale,
      height * scale,
    );
    return {
      src: canvas.toDataURL("image/png"),
      sizes: `${size}x${size}`,
      type: "image/png",
    };
  });
}

/** Connect's own icons, which it serves beside its manifest. */
function connectIcons(connectManifest: string): ManifestIcon[] {
  return ICON_SIZES.map((size) => ({
    src: new URL(`pwa-${size}x${size}.png`, connectManifest).href,
    sizes: `${size}x${size}`,
    type: "image/png",
  }));
}

async function iconsOf(
  app: InstallableApp,
  details: AppDetails | undefined,
  connectManifest: string,
): Promise<ManifestIcon[]> {
  try {
    const src = (await details?.icon?.()) ?? app.icon;
    if (src) return await drawIcons(src);
  } catch {
    // Not an image, or one from a server that does not allow reading it.
  }
  return connectIcons(connectManifest);
}

/** Shared by every copy of this file in the page. */
type PageRunner = {
  /** By drive app id. */
  details: Map<string, AppDetails>;
  /** Set once a copy runs. */
  update?: () => void;
};
const RUNNER = Symbol.for("powerhouse.drive-app-install");

function pageRunner(): PageRunner {
  const page = globalThis as { [RUNNER]?: PageRunner };
  return (page[RUNNER] ??= { details: new Map() });
}

/** The app whose manifest is in the page or being made; "" for none. */
let current = "";
let blobUrl: string | null = null;

function removeLink(): void {
  document.querySelector(`link[rel~="${LINK_TOKEN}"]`)?.remove();
  if (blobUrl) URL.revokeObjectURL(blobUrl);
  blobUrl = null;
}

async function show(
  app: InstallableApp | null,
  details: AppDetails | undefined,
): Promise<void> {
  const key = app ? JSON.stringify([app, Boolean(details?.icon)]) : "";
  if (key === current) return;
  // No link: Connect was built without offline support and installs nothing.
  const connectLink = document.querySelector<HTMLLinkElement>(CONNECT_LINK);
  if (!connectLink) return;
  current = key;
  // At once, so the previous drive's app cannot be installed from this one.
  removeLink();
  if (!app) return;
  const icons = await iconsOf(app, details, connectLink.href);
  if (current !== key) return; // another drive was opened meanwhile
  blobUrl = URL.createObjectURL(
    new Blob([JSON.stringify(manifestOf(app, icons))], {
      type: "application/manifest+json",
    }),
  );
  const link = document.createElement("link");
  link.rel = `manifest ${LINK_TOKEN}`;
  link.href = blobUrl;
  // Connect may have replaced its link while the icons were drawn.
  const before = document.querySelector(CONNECT_LINK);
  if (before) before.before(link);
  else document.head.prepend(link);
}

/**
 * Follows the open drive for the life of the page. Safe to call any number of
 * times, from any package; `own` adds what a package knows about its app.
 */
export function startDriveAppInstall(own?: {
  appId: string;
  details: AppDetails;
}): void {
  if (typeof document === "undefined") return;
  const runner = pageRunner();
  if (own) runner.details.set(own.appId, own.details);
  if (runner.update) {
    runner.update();
    return;
  }
  const store = ensurePHStore();
  let stopFollowingPackages: (() => void) | undefined;
  const update = () => {
    const apps = (store.vetraPackageManager?.packages ?? []).flatMap(
      (pkg) => pkg.editors,
    );
    const app = installableApp(
      store.selectedDriveId,
      store.drives ?? [],
      apps,
      window.location.href,
      runner.details,
    );
    show(app, app ? runner.details.get(app.appId) : undefined).catch(
      (error: unknown) => {
        console.warn("[DriveAppInstall] Could not prepare the app:", error);
      },
    );
  };
  const followPackages = () => {
    stopFollowingPackages?.();
    stopFollowingPackages = store.vetraPackageManager?.subscribe(update);
    update();
  };
  runner.update = update;
  subscribePHStore(store, update, "selectedDriveId");
  subscribePHStore(store, update, "drives");
  subscribePHStore(store, followPackages, "vetraPackageManager");
  followPackages();
}
