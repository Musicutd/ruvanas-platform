import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { renderShopperHomepage, SHOPPER_HOMEPAGE_PUBLIC_IMAGES } from "./shopper-homepage.mjs";

// Fixed local assets only. Never accepts a request path, URL or customer data.
export async function readShopperHomepage() {
  const images = {};
  for (const name of Object.keys(SHOPPER_HOMEPAGE_PUBLIC_IMAGES)) {
    const bytes = await readFile(join(process.cwd(), "assets", "shopper-homepage", `${name}.webp`));
    images[name] = `data:image/webp;base64,${bytes.toString("base64")}`;
  }
  return renderShopperHomepage({ images });
}
