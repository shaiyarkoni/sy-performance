import type { Metadata } from "next";
import { ContentEditor } from "@/components/admin/content-editor";
import { getContent } from "@/lib/content";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "ניהול האתר",
  robots: { index: false, follow: false },
};

export default async function AdminPage() {
  try {
    const content = await getContent({ forEditing: true });
    return <ContentEditor initial={content} />;
  } catch {
    return (
      <main dir="rtl" className="mx-auto max-w-3xl px-6 py-12">
        <h1 className="mb-3 text-2xl font-bold">לא ניתן לטעון את התוכן השמור</h1>
        <p>העריכה נעצרה כדי שלא לדרוס תוכן קיים. נסה לרענן בעוד רגע.</p>
      </main>
    );
  }
}
