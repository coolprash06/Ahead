import { Suspense } from "react";
import { CourseView } from "@/components/CourseView";
import { Loading } from "@/components/ui";
import { MATERIAL } from "@/lib/rag/courses";

// Only courses with ingested material get a page; prerendered at build time.
export function generateStaticParams() {
  return Object.keys(MATERIAL).map((id) => ({ id }));
}

// params is read inside <Suspense> (Next 16 + cacheComponents: reading URL
// data at the top of the page ties the shared shell to one URL).
export default function CoursePage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<Loading />}>
      <CourseFromParams params={params} />
    </Suspense>
  );
}

async function CourseFromParams({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CourseView courseId={id} />;
}
