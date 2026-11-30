import { CourseView } from "@/components/CourseView";
import { MATERIAL } from "@/lib/rag/courses";

// Only courses with ingested material get a page; prerendered at build time.
export function generateStaticParams() {
  return Object.keys(MATERIAL).map((id) => ({ id }));
}

export default async function CoursePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CourseView courseId={id} />;
}
