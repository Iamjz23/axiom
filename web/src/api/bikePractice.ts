import type { BikeCause, BikeRevision, BikeSession } from "../domain/bikePractice";
import { request } from "./client";

function run(id:string,body?:object) {
  return request<BikeSession>("/api/blueprints/"+encodeURIComponent(id)+"/bike-practice",{
    cache:"no-store",...(body ? {method:"POST",body:JSON.stringify(body)} : {}),
  });
}
export const bikeApi = {
  resume: (id:string)=>run(id),
  predict: (id:string,decisionId:string,prediction:BikeCause)=>run(id,{decisionId,prediction}),
  submit: (id:string,decisionId:string,revision:BikeRevision)=>run(id,{decisionId,revision}),
};
