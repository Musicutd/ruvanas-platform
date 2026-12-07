import ShopperHomepage from "./components/ShopperHomepage";
import { renderShopperHomepage, SHOPPER_HOMEPAGE_PUBLIC_IMAGES } from "@/lib/shopper-homepage.mjs";

export const dynamic = "force-dynamic";

export const metadata = {
  robots: { index: false, follow: false, noarchive: true },
  title: "Ruvanas | Discover local vouchers",
  description:
    "Discover local voucher previews and explore how Ruvanas brings shoppers and local businesses together.",
};

export default function HomePage() {
  const { body, css } = renderShopperHomepage({ images: SHOPPER_HOMEPAGE_PUBLIC_IMAGES });
  return <ShopperHomepage body={body} css={css} />;
}
