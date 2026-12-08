import { Suspense } from "react";
import { TwinView } from "@/components/TwinView";
import { Loading } from "@/components/ui";

export default function TwinPage() {
  return (
    <Suspense fallback={<Loading />}>
      <TwinView />
    </Suspense>
  );
}
