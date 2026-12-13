import { HomePage } from "@/components/site/home-page";
import { getContent } from "@/lib/content";

export const revalidate = 60;

export default async function Home() {
  const content = await getContent();

  return <HomePage content={content} />;
}
