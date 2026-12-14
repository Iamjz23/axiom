import type { TransferAttestation, TransferQualification } from "../domain/fieldRecords";
import { request } from "./client";

export function attestTransfer(transferId:string, body:TransferAttestation):Promise<TransferQualification> {
  return request<TransferQualification>("/api/field/transfers/"+encodeURIComponent(transferId)+"/attestation",{
    method:"POST",cache:"no-store",body:JSON.stringify(body),
  });
}
