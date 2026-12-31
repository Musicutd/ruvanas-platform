import ShopperHomepage from "./components/ShopperHomepage";
import {
  renderShopperHomepage,
  SHOPPER_HOMEPAGE_DESCRIPTION,
  SHOPPER_HOMEPAGE_PUBLIC_IMAGES,
  SHOPPER_HOMEPAGE_TITLE
} from "@/lib/shopper-homepage.mjs";

export const dynamic = "force-dynamic";

export const metadata = {
  robots: { index: false, follow: false, noarchive: true },
  title: { absolute: SHOPPER_HOMEPAGE_TITLE },
  description: SHOPPER_HOMEPAGE_DESCRIPTION,
};

export default function HomePage() {
  const { body, css } = renderShopperHomepage({ images: SHOPPER_HOMEPAGE_PUBLIC_IMAGES });
  return <ShopperHomepage body={body} css={css} />;
}
