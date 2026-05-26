import path from 'path';

import { Atlas } from './atlas';
import { BlockMesh } from './block_mesh';
import { BufferGenerator, ChunkedBufferGenerator } from './buffer';
import { EAppEvent, EventManager } from './event';
import { IExporter } from './exporters/base_exporter';
import { ExporterFactory } from './exporters/exporters';
import { ImporterFactor } from './importers/importers';
import { Localiser } from './localiser';
import { Mesh } from './mesh';
import { ProgressManager, TTaskHandle } from './progress';
import { ASSERT } from './util/error_util';
import { Vector3 } from './vector';
import { VoxelMesh } from './voxel_mesh';
import { IVoxeliser } from './voxelisers/base-voxeliser';
import { VoxeliserFactory } from './voxelisers/voxelisers';
import { AppConfig } from './config';
import { AssignParams, ComputeLightPropagationParams, ExportParams, ImportParams, InitParams, PaintLightLevelParams, PaintVoxelParams, RenderMeshParams, RenderNextBlockMeshChunkParams, RenderNextVoxelMeshChunkParams, SetMaterialsParams, SettingsParams, TFromWorkerMessage, VoxeliseParams } from './worker_types';

export class WorkerClient {
    private static _instance: WorkerClient;
    public static get Get() {
        return this._instance || (this._instance = new this());
    }

    private constructor() {
    }

    private _loadedMesh?: Mesh;
    private _loadedVoxelMesh?: VoxelMesh;
    private _loadedBlockMesh?: BlockMesh;

    /**
     * This function should only be called if the client is using the worker.
     */
    public init(params: InitParams.Input): InitParams.Output {
        EventManager.Get.add(EAppEvent.onTaskStart, (e: any) => {
            const message: TFromWorkerMessage = {
                action: 'Progress',
                payload: {
                    type: 'Started',
                    taskId: e[0],
                },
            };
            postMessage(message);
        });

        EventManager.Get.add(EAppEvent.onTaskProgress, (e: any) => {
            const message: TFromWorkerMessage = {
                action: 'Progress',
                payload: {
                    type: 'Progress',
                    taskId: e[0],
                    percentage: e[1],
                },
            };
            postMessage(message);
        });

        EventManager.Get.add(EAppEvent.onTaskEnd, (e: any) => {
            const message: TFromWorkerMessage = {
                action: 'Progress',
                payload: {
                    type: 'Finished',
                    taskId: e[0],
                },
            };
            postMessage(message);
        });

        // TODO: Async: should await
        Localiser.Get.init();

        return {};
    }

    public async settings(params: SettingsParams.Input): Promise<SettingsParams.Output> {
        await Localiser.Get.changeLanguage(params.language);

        return {};
    }

    public async import(params: ImportParams.Input): Promise<ImportParams.Output> {
        const parsed = path.parse(params.file.name);

        const importer = ImporterFactor.GetImporter(parsed.ext === '.obj' ? 'obj' : 'gltf');
        this._loadedMesh = await importer.import(params.file);

        this._loadedMesh.processMesh(params.rotation.y, params.rotation.x, params.rotation.z);

        return {
            triangleCount: this._loadedMesh.getTriangleCount(),
            dimensions: this._loadedMesh.getBounds().getDimensions(),
            materials: this._loadedMesh.getMaterials(),
        };
    }

    public setMaterials(params: SetMaterialsParams.Input): SetMaterialsParams.Output {
        ASSERT(this._loadedMesh !== undefined);

        this._loadedMesh.setMaterials(params.materials);

        return {
            materials: this._loadedMesh.getMaterials(),
            materialsChanged: Array.from(params.materials.keys()), // TODO: Change to actual materials changed
        };
    }

    public renderMesh(params: RenderMeshParams.Input): RenderMeshParams.Output {
        ASSERT(this._loadedMesh !== undefined);

        return {
            buffers: BufferGenerator.fromMesh(this._loadedMesh),
            dimensions: this._loadedMesh.getBounds().getDimensions(),
        };
    }


    public voxelise(params: VoxeliseParams.Input): VoxeliseParams.Output {
        ASSERT(this._loadedMesh !== undefined);

        const voxeliser: IVoxeliser = VoxeliserFactory.GetVoxeliser(params.voxeliser);
        this._loadedVoxelMesh = voxeliser.voxelise(this._loadedMesh, params);
        this._loadedVoxelMesh.calculateNeighbours();

        this._voxelMeshChunkIndex = 0;

        return {
        };
    }

    private _voxelMeshChunkIndex = 0;
    private _voxelMeshProgressHandle?: TTaskHandle;
    public renderChunkedVoxelMesh(params: RenderNextVoxelMeshChunkParams.Input): RenderNextVoxelMeshChunkParams.Output {
        ASSERT(this._loadedVoxelMesh !== undefined);

        const isFirstChunk = this._voxelMeshChunkIndex === 0;
        if (isFirstChunk) {
            this._voxelMeshProgressHandle = ProgressManager.Get.start('VoxelMeshBuffer');
            this._loadedVoxelMesh.setRenderParams(params);
        }

        const buffer = this._loadedVoxelMesh.getChunkedBuffer(this._voxelMeshChunkIndex);
        ++this._voxelMeshChunkIndex;

        if (this._voxelMeshProgressHandle !== undefined) {
            if (buffer.moreVoxelsToBuffer) {
                ProgressManager.Get.progress(this._voxelMeshProgressHandle, buffer.progress);
            } else {
                ProgressManager.Get.end(this._voxelMeshProgressHandle);
                this._voxelMeshProgressHandle = undefined;
            }
        }

        return {
            buffer: buffer,
            dimensions: this._loadedVoxelMesh.getBounds().getDimensions(),
            voxelSize: 1.0 / params.desiredHeight,
            moreVoxelsToBuffer: buffer.moreVoxelsToBuffer,
            isFirstChunk: isFirstChunk,
        };
    }

    public assign(params: AssignParams.Input): AssignParams.Output {
        ASSERT(this._loadedVoxelMesh !== undefined);

        this._loadedBlockMesh = BlockMesh.createFromVoxelMesh(this._loadedVoxelMesh, params);

        this._blockMeshChunkIndex = 0;

        return {
        };
    }

    private _blockMeshChunkIndex = 0;
    //private _blockMeshProgressHandle?: TTaskHandle;
    public renderChunkedBlockMesh(params: RenderNextBlockMeshChunkParams.Input): RenderNextBlockMeshChunkParams.Output {
        ASSERT(this._loadedBlockMesh !== undefined);

        const isFirstChunk = this._blockMeshChunkIndex === 0;
        if (isFirstChunk) {
            //this._blockMeshProgressHandle = ProgressManager.Get.start('BlockMeshBuffer');
        }

        const buffer = this._loadedBlockMesh.getChunkedBuffer(this._blockMeshChunkIndex);
        ++this._blockMeshChunkIndex;

        /*
        if (this._blockMeshProgressHandle !== undefined) {
            if (buffer.moreBlocksToBuffer) {
                ProgressManager.Get.progress(this._blockMeshProgressHandle, buffer.progress);
            } else {
                ProgressManager.Get.end(this._blockMeshProgressHandle);
                this._blockMeshProgressHandle = undefined;
            }
        }
        */

        const atlas = Atlas.load(params.textureAtlas);
        ASSERT(atlas !== undefined);

        return {
            buffer: buffer,
            bounds: this._loadedBlockMesh.getVoxelMesh().getBounds(),
            atlasTexturePath: atlas.getAtlasTexturePath(),
            atlasSize: atlas.getAtlasSize(),
            moreBlocksToBuffer: buffer.moreBlocksToBuffer,
            isFirstChunk: isFirstChunk,
        };
    }

    /*
    public renderBlockMesh(params: RenderBlockMeshParams.Input): RenderBlockMeshParams.Output {
        ASSERT(this._loadedBlockMesh !== undefined);

        const atlas = Atlas.load(params.textureAtlas);
        ASSERT(atlas !== undefined);

        return {
            buffer: this._loadedBlockMesh.getBuffer(),
            dimensions: this._loadedBlockMesh.getVoxelMesh().getBounds().getDimensions(),
            atlasTexturePath: atlas.getAtlasTexturePath(),
            atlasSize: atlas.getAtlasSize(),
        };
    }
    */

    public paintVoxel(params: PaintVoxelParams.Input): PaintVoxelParams.Output {
        ASSERT(this._loadedVoxelMesh !== undefined);

        const { voxelSize, gridOffset } = params;

        // Transform world-space ray to voxel grid space
        const ogx = params.rayOrigin.x / voxelSize - gridOffset.x;
        const ogy = params.rayOrigin.y / voxelSize - gridOffset.y;
        const ogz = params.rayOrigin.z / voxelSize - gridOffset.z;
        // Divide direction by voxelSize so it is in grid units
        const dgx = params.rayDir.x / voxelSize;
        const dgy = params.rayDir.y / voxelSize;
        const dgz = params.rayDir.z / voxelSize;

        let vx = Math.floor(ogx);
        let vy = Math.floor(ogy);
        let vz = Math.floor(ogz);

        const stepX = dgx > 0 ? 1 : (dgx < 0 ? -1 : 0);
        const stepY = dgy > 0 ? 1 : (dgy < 0 ? -1 : 0);
        const stepZ = dgz > 0 ? 1 : (dgz < 0 ? -1 : 0);

        const tDeltaX = dgx !== 0 ? Math.abs(1 / dgx) : Infinity;
        const tDeltaY = dgy !== 0 ? Math.abs(1 / dgy) : Infinity;
        const tDeltaZ = dgz !== 0 ? Math.abs(1 / dgz) : Infinity;

        let tMaxX = dgx > 0 ? ((Math.floor(ogx) + 1) - ogx) / dgx
                  : dgx < 0 ? (Math.floor(ogx) - ogx) / dgx
                  : Infinity;
        let tMaxY = dgy > 0 ? ((Math.floor(ogy) + 1) - ogy) / dgy
                  : dgy < 0 ? (Math.floor(ogy) - ogy) / dgy
                  : Infinity;
        let tMaxZ = dgz > 0 ? ((Math.floor(ogz) + 1) - ogz) / dgz
                  : dgz < 0 ? (Math.floor(ogz) - ogz) / dgz
                  : Infinity;

        const bounds = this._loadedVoxelMesh.getBounds();
        const maxSteps = (bounds.max.x - bounds.min.x + bounds.max.y - bounds.min.y + bounds.max.z - bounds.min.z) * 2 + 10;
        const noHit: PaintVoxelParams.Output = { hit: false, chunkIndex: 0, voxelIndexInChunk: 0, colour: params.colour };

        for (let step = 0; step < maxSteps; ++step) {
            // Out of bounds — stop marching
            if (vx < bounds.min.x - 1 || vx > bounds.max.x + 1 ||
                vy < bounds.min.y - 1 || vy > bounds.max.y + 1 ||
                vz < bounds.min.z - 1 || vz > bounds.max.z + 1) {
                break;
            }

            const pos = new Vector3(vx, vy, vz);
            if (this._loadedVoxelMesh.isVoxelAt(pos)) {
                this._loadedVoxelMesh.paintVoxel(pos, params.colour);

                const voxels = this._loadedVoxelMesh.getVoxels();
                const voxelIndex = voxels.findIndex(v => v.position.equals(pos));
                if (voxelIndex < 0) return noHit;

                const CHUNK_SIZE = AppConfig.Get.VOXEL_BUFFER_CHUNK_SIZE;
                return {
                    hit: true,
                    chunkIndex: Math.floor(voxelIndex / CHUNK_SIZE),
                    voxelIndexInChunk: voxelIndex % CHUNK_SIZE,
                    colour: params.colour,
                };
            }

            // Advance DDA
            if (tMaxX < tMaxY && tMaxX < tMaxZ) {
                vx += stepX;
                tMaxX += tDeltaX;
            } else if (tMaxY < tMaxZ) {
                vy += stepY;
                tMaxY += tDeltaY;
            } else {
                vz += stepZ;
                tMaxZ += tDeltaZ;
            }
        }

        return noHit;
    }

    public paintLightLevel(params: PaintLightLevelParams.Input): PaintLightLevelParams.Output {
        ASSERT(this._loadedVoxelMesh !== undefined);

        const { voxelSize, gridOffset } = params;
        const ogx = params.rayOrigin.x / voxelSize - gridOffset.x;
        const ogy = params.rayOrigin.y / voxelSize - gridOffset.y;
        const ogz = params.rayOrigin.z / voxelSize - gridOffset.z;
        const dgx = params.rayDir.x / voxelSize;
        const dgy = params.rayDir.y / voxelSize;
        const dgz = params.rayDir.z / voxelSize;

        let vx = Math.floor(ogx), vy = Math.floor(ogy), vz = Math.floor(ogz);
        const stepX = dgx > 0 ? 1 : (dgx < 0 ? -1 : 0);
        const stepY = dgy > 0 ? 1 : (dgy < 0 ? -1 : 0);
        const stepZ = dgz > 0 ? 1 : (dgz < 0 ? -1 : 0);
        const tDeltaX = dgx !== 0 ? Math.abs(1 / dgx) : Infinity;
        const tDeltaY = dgy !== 0 ? Math.abs(1 / dgy) : Infinity;
        const tDeltaZ = dgz !== 0 ? Math.abs(1 / dgz) : Infinity;
        let tMaxX = dgx > 0 ? ((Math.floor(ogx)+1)-ogx)/dgx : dgx < 0 ? (Math.floor(ogx)-ogx)/dgx : Infinity;
        let tMaxY = dgy > 0 ? ((Math.floor(ogy)+1)-ogy)/dgy : dgy < 0 ? (Math.floor(ogy)-ogy)/dgy : Infinity;
        let tMaxZ = dgz > 0 ? ((Math.floor(ogz)+1)-ogz)/dgz : dgz < 0 ? (Math.floor(ogz)-ogz)/dgz : Infinity;

        const bounds = this._loadedVoxelMesh.getBounds();
        const maxSteps = (bounds.max.x-bounds.min.x + bounds.max.y-bounds.min.y + bounds.max.z-bounds.min.z)*2+10;

        for (let step = 0; step < maxSteps; ++step) {
            if (vx < bounds.min.x-1 || vx > bounds.max.x+1 ||
                vy < bounds.min.y-1 || vy > bounds.max.y+1 ||
                vz < bounds.min.z-1 || vz > bounds.max.z+1) break;

            const pos = new Vector3(vx, vy, vz);
            if (this._loadedVoxelMesh.isVoxelAt(pos)) {
                this._loadedVoxelMesh.setLightLevel(pos, params.level);
                return { hit: true };
            }

            if (tMaxX < tMaxY && tMaxX < tMaxZ) { vx += stepX; tMaxX += tDeltaX; }
            else if (tMaxY < tMaxZ) { vy += stepY; tMaxY += tDeltaY; }
            else { vz += stepZ; tMaxZ += tDeltaZ; }
        }

        return { hit: false };
    }

    // Cached propagated light for the current light viewport build pass
    private _cachedPropagatedLight: Map<number, number> | null = null;
    private _lightMeshChunkIndex = 0;

    public renderChunkedLightMesh(params: ComputeLightPropagationParams.Input): ComputeLightPropagationParams.Output {
        ASSERT(this._loadedVoxelMesh !== undefined);

        const isFirstChunk = params.chunkIndex === 0;
        if (isFirstChunk) {
            this._cachedPropagatedLight = this._loadedVoxelMesh.computePropagatedLight();
            this._lightMeshChunkIndex = 0;
        }

        ASSERT(this._cachedPropagatedLight !== null);
        const buffer = ChunkedBufferGenerator.lightViewFromVoxelMesh(
            this._loadedVoxelMesh,
            this._cachedPropagatedLight,
            { desiredHeight: params.desiredHeight, enableAmbientOcclusion: params.enableAmbientOcclusion },
            this._lightMeshChunkIndex,
        );
        ++this._lightMeshChunkIndex;

        if (!buffer.moreVoxelsToBuffer) {
            this._cachedPropagatedLight = null;
        }

        return {
            buffer,
            moreVoxelsToBuffer: buffer.moreVoxelsToBuffer,
            isFirstChunk,
            progress: buffer.progress,
        };
    }

    public export(params: ExportParams.Input): ExportParams.Output {
        ASSERT(this._loadedBlockMesh !== undefined);

        const exporter: IExporter = ExporterFactory.GetExporter(params.exporter);
        const files = exporter.export(this._loadedBlockMesh);

        return {
            files: files,
        };
    }
}
