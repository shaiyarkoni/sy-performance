import { promises as fs } from "node:fs";
import path from "node:path";
import { get, put } from "@vercel/blob";
import type { SiteContent } from "./types";

const CONTENT_PATH = path.join(process.cwd(), "data", "content.json");
const BLOB_PATHNAME = "site-content.json";
const ADMIN_CONTENT_VERSION = 1;

type StoredContent = SiteContent & { _adminContentVersion?: number };

class ContentStorageError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ContentStorageError";
  }
}

function useBlobStorage() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

async function readFromBlob(): Promise<StoredContent | null> {
  try {
    const result = await get(BLOB_PATHNAME, {
      access: "private",
      useCache: false,
    });
    if (!result) return null;
    if (result.statusCode !== 200 || !result.stream) {
      throw new Error("Blob returned no content");
    }
    const text = await new Response(result.stream).text();
    const data: unknown = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data) ||
        !("hero" in data) || !("programs" in data) || !("contact" in data)) {
      throw new Error("Unexpected site content");
    }
    return data as StoredContent;
  } catch (cause) {
    throw new ContentStorageError("Could not read saved site content", { cause });
  }
}

async function writeToBlob(content: StoredContent): Promise<void> {
  await put(BLOB_PATHNAME, JSON.stringify(content, null, 2), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
}

async function readFromFile(): Promise<SiteContent> {
  const raw = await fs.readFile(CONTENT_PATH, "utf8");
  return JSON.parse(raw) as SiteContent;
}

/** Promo fields from repo override blob for matching program ids. */
function mergeProgramPromos(
  content: SiteContent,
  promoSource: SiteContent["programs"]["items"],
): SiteContent {
  const promoById = new Map(
    promoSource.map((item) => [
      item.id,
      {
        originalPrice: item.originalPrice,
        price: item.price,
        promoLabel: item.promoLabel,
        priceNote: item.priceNote,
        priceSubnote: item.priceSubnote,
      },
    ]),
  );

  return {
    ...content,
    programs: {
      ...content.programs,
      items: content.programs.items.map((item) => {
        const promo = promoById.get(item.id);
        if (!promo) return item;

        return {
          ...item,
          originalPrice: promo.originalPrice,
          price: promo.price,
          promoLabel: promo.promoLabel,
          priceNote: promo.priceNote,
          priceSubnote: promo.priceSubnote,
        };
      }),
    },
  };
}

/** Certificate image paths from repo when files live in /uploads (Blob may be stale). */
function mergeCertificateImages(
  content: SiteContent,
  fileContent: SiteContent,
): SiteContent {
  const fileImageById = new Map(
    fileContent.certificates.items.map((item) => [item.id, item.image]),
  );

  return {
    ...content,
    certificates: {
      ...content.certificates,
      items: content.certificates.items.map((item) => {
        const fileImage = fileImageById.get(item.id);
        if (!fileImage || fileImage.includes("/placeholders/")) return item;

        return { ...item, image: fileImage };
      }),
    },
  };
}

/** Contact social links from repo override blob (works even when Blob is stale). */
function mergeContactSocials(
  content: SiteContent,
  fileContent: SiteContent,
): SiteContent {
  return {
    ...content,
    contact: {
      ...content.contact,
      socials: fileContent.contact.socials,
    },
  };
}

/** Repo overrides for hero copy, program promos, certificate images, and socials. */
function mergeRepoOverrides(
  content: SiteContent,
  fileContent: SiteContent,
): SiteContent {
  return mergeCertificateImages(
    mergeContactSocials(
      mergeProgramPromos(
        {
          ...content,
          hero: {
            ...content.hero,
            kicker: fileContent.hero.kicker,
            title: fileContent.hero.title,
            stats: fileContent.hero.stats,
          },
          about: {
            ...content.about,
            image: fileContent.about.image || content.about.image,
          },
        },
        fileContent.programs.items,
      ),
      fileContent,
    ),
    fileContent,
  );
}

export async function getContent(
  { forEditing = false }: { forEditing?: boolean } = {},
): Promise<SiteContent> {
  const fileContent = await readFromFile();
  if (!useBlobStorage()) {
    if (forEditing && process.env.VERCEL) {
      throw new ContentStorageError("Persistent content storage is not connected");
    }
    return fileContent;
  }
  try {
    const saved = await readFromBlob();
    if (!saved) return fileContent;
    const { _adminContentVersion: version, ...content } = saved;
    // Preserve the current appearance of legacy content until the first save.
    // The editor starts with those visible values; verified saves then take priority.
    if (version === ADMIN_CONTENT_VERSION) return content;
    return mergeRepoOverrides(content, fileContent);
  } catch (error) {
    // Keep the public site available, but never let the admin edit fallback data.
    if (forEditing) throw error;
    console.error("Public site is using fallback content after a storage read failure");
    return fileContent;
  }
}

export async function writeContent(content: SiteContent): Promise<void> {
  if (useBlobStorage()) {
    // Do not overwrite potentially newer data after a failed storage read.
    await readFromBlob();
    const snapshot = { ...content, _adminContentVersion: ADMIN_CONTENT_VERSION };
    await writeToBlob(snapshot);
    const persisted = await readFromBlob();
    if (JSON.stringify(persisted) !== JSON.stringify(snapshot)) {
      throw new ContentStorageError("Could not verify the saved site content");
    }
    return;
  }

  if (process.env.VERCEL) {
    throw new Error(
      "BLOB_REQUIRED: חבר Blob Store ב-Vercel (Storage → Blob) כדי לשמור מה-admin.",
    );
  }

  const payload = JSON.stringify(content, null, 2);
  await fs.writeFile(CONTENT_PATH, `${payload}\n`, "utf8");
  if (JSON.stringify(await readFromFile()) !== JSON.stringify(content)) {
    throw new ContentStorageError("Could not verify the saved local content");
  }
}
