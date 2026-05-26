import { EFaceVisibility } from './block_assigner';
import { Bounds } from './bounds';
import { ChunkedBufferGenerator, TVoxelMeshBufferDescription } from './buffer';
import { RGBA } from './colour';
import { OcclusionManager } from './occlusion';
import { TOptional } from './util';
import { ASSERT } from './util/error_util';
import { LOGF } from './util/log_util';
import { Vector3 } from './vector';
import { RenderNextVoxelMeshChunkParams, VoxeliseParams } from './worker_types';

export interface Voxel {
    position: Vector3,
    colour: RGBA,
    collisions: number,
    neighbours: number,
}

export type TVoxelOverlapRule = 'first' | 'average';

export type TVoxelMeshParams = Pick<VoxeliseParams.Input, 'voxelOverlapRule' | 'enableAmbientOcclusion'>;

export class VoxelMesh {
    private _voxels: Map<number, Voxel>;
    private _voxelsArray: Voxel[] | null = null;
    private _bounds: Bounds;
    private _voxelMeshParams: TVoxelMeshParams;

    public constructor(voxelMeshParams: TVoxelMeshParams) {
        this._voxels = new Map();
        this._bounds = Bounds.getInfiniteBounds();
        this._voxelMeshParams = voxelMeshParams;
        this._recreateBuffer = true;
    }

    public getVoxels(): Voxel[] {
        if (this._voxelsArray === null) {
            this._voxelsArray = Array.from(this._voxels.values());
        }
        return this._voxelsArray;
    }

    public isVoxelAt(pos: Vector3): boolean {
        return this._voxels.has(pos.hash());
    }

    public isOpaqueVoxelAt(pos: Vector3): boolean {
        const voxel = this.getVoxelAt(pos);
        if (voxel) {
            return voxel.colour.a == 1.0;
        }
        return false;
    }

    public getVoxelAt(pos: Vector3): TOptional<Voxel> {
        return this._voxels.get(pos.hash());
    }

    public static getFullFaceVisibility(): EFaceVisibility {
        return EFaceVisibility.Up | EFaceVisibility.Down | EFaceVisibility.North | EFaceVisibility.West | EFaceVisibility.East | EFaceVisibility.South;
    }

    public getFaceVisibility(pos: Vector3) {
        let visibility: EFaceVisibility = 0;
        if (!this.isOpaqueVoxelAt(Vector3.add(pos, new Vector3(0, 1, 0)))) {
            visibility += EFaceVisibility.Up;
        }
        if (!this.isOpaqueVoxelAt(Vector3.add(pos, new Vector3(0, -1, 0)))) {
            visibility += EFaceVisibility.Down;
        }
        if (!this.isOpaqueVoxelAt(Vector3.add(pos, new Vector3(1, 0, 0)))) {
            visibility += EFaceVisibility.North;
        }
        if (!this.isOpaqueVoxelAt(Vector3.add(pos, new Vector3(-1, 0, 0)))) {
            visibility += EFaceVisibility.South;
        }
        if (!this.isOpaqueVoxelAt(Vector3.add(pos, new Vector3(0, 0, 1)))) {
            visibility += EFaceVisibility.East;
        }
        if (!this.isOpaqueVoxelAt(Vector3.add(pos, new Vector3(0, 0, -1)))) {
            visibility += EFaceVisibility.West;
        }
        return visibility;
    }

    public addVoxel(inPos: Vector3, colour: RGBA) {
        if (colour.a === 0) {
            return;
        }

        const pos = inPos.copy().round();
        const voxel = this._voxels.get(pos.hash());

        if (voxel !== undefined) {
            if (this._voxelMeshParams.voxelOverlapRule === 'average') {
                voxel.colour.r = ((voxel.colour.r * voxel.collisions) + colour.r) / (voxel.collisions + 1);
                voxel.colour.g = ((voxel.colour.g * voxel.collisions) + colour.g) / (voxel.collisions + 1);
                voxel.colour.b = ((voxel.colour.b * voxel.collisions) + colour.b) / (voxel.collisions + 1);
                voxel.colour.a = ((voxel.colour.a * voxel.collisions) + colour.a) / (voxel.collisions + 1);
                ++voxel.collisions;
            }
        } else {
            this._voxels.set(pos.hash(), {
                position: pos,
                colour: colour,
                collisions: 1,
                neighbours: 0,
            });
            this._bounds.extendByPoint(pos);
            this._voxelsArray = null;
        }
    }

    public getBounds() {
        return this._bounds;
    }

    public getVoxelCount(): number {
        return this._voxels.size;
    }

    public paintVoxel(pos: Vector3, colour: RGBA) {
        const voxel = this._voxels.get(pos.hash());
        if (voxel === undefined) return false;
        voxel.colour = colour;
        this._voxelsArray = null;
        return true;
    }

    // Light levels: Minecraft light emission 0–15 per voxel
    private _lightLevels: Map<number, number> = new Map();

    public setLightLevel(pos: Vector3, level: number) {
        const hash = pos.hash();
        if (!this._voxels.has(hash)) return false;
        if (level === 0) {
            this._lightLevels.delete(hash);
        } else {
            this._lightLevels.set(hash, Math.max(0, Math.min(15, Math.round(level))));
        }
        return true;
    }

    public getLightLevel(pos: Vector3): number {
        return this._lightLevels.get(pos.hash()) ?? 0;
    }

    public getAllLightLevels(): Map<number, number> {
        return this._lightLevels;
    }

    public hasAnyLightLevels(): boolean {
        return this._lightLevels.size > 0;
    }

    /**
     * BFS flood-fill from all light-emitting voxels.
     * Returns a map of voxel hash → propagated light level (0–15).
     * Only voxels that exist in the mesh receive light.
     */
    public computePropagatedLight(): Map<number, number> {
        const result = new Map<number, number>();
        // queue entries: [x, y, z, level]
        const queue: Array<[number, number, number, number]> = [];

        this._lightLevels.forEach((level, hash) => {
            const voxel = this._voxels.get(hash);
            if (voxel && level > 0) {
                result.set(hash, level);
                queue.push([voxel.position.x, voxel.position.y, voxel.position.z, level]);
            }
        });

        const dirs: Array<[number, number, number]> = [
            [1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1],
        ];

        let head = 0;
        while (head < queue.length) {
            const [x, y, z, level] = queue[head++];
            if (level <= 1) continue;
            for (const [dx, dy, dz] of dirs) {
                const nx = x + dx, ny = y + dy, nz = z + dz;
                const nHash = (new Vector3(nx, ny, nz)).hash();
                if (!this._voxels.has(nHash)) continue;
                const newLevel = level - 1;
                const existing = result.get(nHash) ?? 0;
                if (newLevel > existing) {
                    result.set(nHash, newLevel);
                    queue.push([nx, ny, nz, newLevel]);
                }
            }
        }

        return result;
    }

    private static _Neighbours = [
        new Vector3(1, 1, -1),
        new Vector3(0, 1, -1),
        new Vector3(-1, 1, -1),
        new Vector3(1, 0, -1),
        new Vector3(-1, 0, -1),
        new Vector3(1, -1, -1),
        new Vector3(0, -1, -1),
        new Vector3(-1, -1, -1),
        new Vector3(1, 1, 0),
        new Vector3(-1, 1, 0),
        new Vector3(1, -1, 0),
        new Vector3(-1, -1, 0),
        new Vector3(1, 1, 1),
        new Vector3(0, 1, 1),
        new Vector3(-1, 1, 1),
        new Vector3(1, 0, 1),
        new Vector3(-1, 0, 1),
        new Vector3(1, -1, 1),
        new Vector3(0, -1, 1),
        new Vector3(-1, -1, 1),
    ].map((neighbourOffset) => {
        const inverseOffset = neighbourOffset.copy().negate();

        return {
            offset: neighbourOffset,
            index: OcclusionManager.getNeighbourIndex(neighbourOffset),
            inverseIndex: OcclusionManager.getNeighbourIndex(inverseOffset),
        };
    });

    /**
     * Goes through each voxel and calculates what voxel neighbours it has.
     * This is used for ambient occlusion.
     * @note This does NOT check all 27 neighbours, i.e. it does not check voxels
     * directly up, down, north, south, east, west as they're not needed.
     */
    public calculateNeighbours() {
        if (!this._voxelMeshParams.enableAmbientOcclusion) {
            return;
        }

        const pos = new Vector3(0, 0, 0);

        this._voxels.forEach((voxel) => {
            voxel.neighbours = 0;

            VoxelMesh._Neighbours.forEach((neighbour) => {
                pos.setFrom(voxel.position);
                pos.add(neighbour.offset);

                if (this.isVoxelAt(pos)) {
                    voxel.neighbours |= (1 << neighbour.index);
                }
            });
        });
    }

    public getNeighbours(pos: Vector3) {
        return this._voxels.get(pos.hash())?.neighbours ?? 0;
    }

    /*
     * Returns true if a voxel at position 'pos' has a neighbour with offset 'offset'
     * Offset must be a vector that exists within this._neighbours defined above
     */
    public hasNeighbour(pos: Vector3, offset: Vector3): boolean {
        return (this.getNeighbours(pos) & (1 << OcclusionManager.getNeighbourIndex(offset))) > 0;
    }

    private _renderParams?: RenderNextVoxelMeshChunkParams.Input;
    private _recreateBuffer: boolean;
    public setRenderParams(params: RenderNextVoxelMeshChunkParams.Input) {
        this._renderParams = params;
        this._recreateBuffer = true;
        this._bufferChunks = [];
    }

    /*
    private _buffer?: TVoxelMeshBufferDescription;
    public getBuffer(): TVoxelMeshBufferDescription {
        ASSERT(this._renderParams, 'Called VoxelMesh.getBuffer() without setting render params');
        if (this._buffer === undefined || this._recreateBuffer) {
            this._buffer = BufferGenerator.fromVoxelMesh(this, this._renderParams);
            this._recreateBuffer = false;
        }
        return this._buffer;
    }
    */

    private _bufferChunks: Array<TVoxelMeshBufferDescription & { moreVoxelsToBuffer: boolean, progress: number }> = [];
    public getChunkedBuffer(chunkIndex: number): TVoxelMeshBufferDescription & { moreVoxelsToBuffer: boolean, progress: number } {
        ASSERT(this._renderParams, 'Called VoxelMesh.getChunkedBuffer() without setting render params');
        if (this._bufferChunks[chunkIndex] === undefined) {
            LOGF(`[VoxelMesh]: getChunkedBuffer: ci: ${chunkIndex} not cached`);
            this._bufferChunks[chunkIndex] = ChunkedBufferGenerator.fromVoxelMesh(this, this._renderParams, chunkIndex);
        } else {
            LOGF(`[VoxelMesh]: getChunkedBuffer: ci: ${chunkIndex} cached`);
        }
        return this._bufferChunks[chunkIndex];
    }
}
