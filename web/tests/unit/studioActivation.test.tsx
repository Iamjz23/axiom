import {renderHook} from "@testing-library/react";
import {expect,it,vi} from "vitest";
import {useStudioActivation} from "../../src/panels/studioActivation";

it("revokes a previously rendered callback when a local ordinal changes without a store change",()=>{
  const seen=vi.fn();
  const {result,rerender}=renderHook(({ordinal})=>{
    const activate=useStudioActivation();
    return activate(()=>seen(ordinal));
  },{initialProps:{ordinal:7}});
  const old=result.current;
  rerender({ordinal:8});
  old();
  expect(seen).not.toHaveBeenCalled();
  result.current();
  expect(seen.mock.calls).toEqual([[8]]);
});
