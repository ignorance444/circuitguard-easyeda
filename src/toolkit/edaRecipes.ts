// 根据 jlcmcp 的 API 索引整理。仅作提示模板，不执行模型返回的代码。
export const edaRecipes = {
  readOnly: ["eda.dmt_SelectControl.getCurrentDocumentInfo()", "eda.pcb_PrimitiveComponent.getAll()",
    "eda.pcb_PrimitivePad.getAll()", "eda.pcb_PrimitiveLine.getAll()", "eda.sch_PrimitiveComponent.getAll()"],
  copyOnly: ["eda.sch_Drc.check(true, false, true)", "eda.pcb_Document.importChanges(undefined, true)",
    "eda.pcb_Drc.check(true, true, true)"],
};
