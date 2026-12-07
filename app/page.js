import ShopperHomepage from "./components/ShopperHomepage";
import { readShopperHomepage } from "@/lib/shopper-homepage-document.mjs";

export const dynamic = "force-dynamic";

export const metadata = {
  robots: { index: false, follow: false, noarchive: true },
  title: "Ruvanas | Discover local vouchers",
  description:
    "Discover local voucher previews and explore how Ruvanas brings shoppers and local businesses together.",
};

export default async function HomePage() {
  const { body, css } = await readShopperHomepage();
  return <ShopperHomepage body={body} css={css} />;
}
