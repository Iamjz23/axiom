import {studyOptions,type StudyRequest} from "../domain/optionStudy";
import type {GraphPayload} from "../domain/snapshot";
import {sourceFree} from "./studyInput";

self.onmessage=({data}:MessageEvent<{graph:GraphPayload;request:StudyRequest}>)=>{
  const {graph,request}=data;
  self.postMessage(sourceFree(graph)?studyOptions(graph,request):null);
};
