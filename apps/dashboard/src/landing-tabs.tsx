import { ApiExample, apiExamples } from "./landing-examples";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./components/ui/tabs";

/** The API examples as Rinci UI tabs. Loaded after the landing page is on screen. */
export default function ApiExampleTabs() {
  return (
    <Tabs defaultValue={apiExamples[0]?.id}>
      <TabsList aria-label="API examples" className="border-line">
        {apiExamples.map((example) => (
          <TabsTrigger
            className="px-5 py-3.5 text-[14px] font-medium data-[selected]:border-signal"
            key={example.id}
            value={example.id}
          >
            {example.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {apiExamples.map((example) => (
        <TabsContent className="pt-0" key={example.id} value={example.id}>
          <ApiExample example={example} />
        </TabsContent>
      ))}
    </Tabs>
  );
}
