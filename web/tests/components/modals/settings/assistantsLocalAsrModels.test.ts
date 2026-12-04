import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_LIVE_SERVICE_MODEL_ID,
  resolveLocalAsrModels,
} from "../../../../src/components/modals/settings/assistantsLocalAsrModels";

const finalModel = {
  model_id: "sherpa_onnx_sense_voice_zh_en_ja_ko_yue_int8",
  kind: "asr",
  title: "sherpa-onnx SenseVoice zh/en/ja/ko/yue int8",
  status: "downloading",
  progress_percent: 19,
  total_size_bytes: 163002883,
  offline: { engine: "sense_voice" },
  streaming: {},
};

describe("assistants local ASR model selection", () => {
  it("preserves default streaming model download progress when capability metadata is missing", () => {
    const downloadingLiveModel = {
      model_id: DEFAULT_LIVE_SERVICE_MODEL_ID,
      kind: "asr",
      title: "sherpa-onnx streaming Paraformer trilingual zh/cantonese/en int8",
      status: "downloading",
      progress_percent: 19,
      total_size_bytes: 1047671211,
      streaming: {},
    };
    const selected = resolveLocalAsrModels({
      configuredModelId: finalModel.model_id,
      serviceModels: [finalModel, downloadingLiveModel],
      serviceModelsById: {
        [finalModel.model_id]: finalModel,
        [downloadingLiveModel.model_id]: downloadingLiveModel,
      },
    });

    expect(selected.liveModel?.model_id).toBe(DEFAULT_LIVE_SERVICE_MODEL_ID);
    expect(selected.liveModel?.status).toBe("downloading");
    expect(selected.liveModel?.progress_percent).toBe(19);
    expect(selected.liveModel?.total_size_bytes).toBe(1047671211);
    expect(selected.liveModel?.streaming).toEqual({ engine: "paraformer" });
  });
});
