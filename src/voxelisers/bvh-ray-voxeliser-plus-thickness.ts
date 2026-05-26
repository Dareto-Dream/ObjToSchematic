import { Mesh } from '../mesh';
import { ProgressManager } from '../progress';
import { Axes, axesToDirection } from '../ray';
import { LOG } from '../util/log_util';
import { Vector3 } from '../vector';
import { VoxelMesh } from '../voxel_mesh';
import { VoxeliseParams } from '../worker_types';
import { IVoxeliser } from './base-voxeliser';

const bvhtree = require('bvh-tree');

/**
 * This voxeliser works by projecting rays onto each triangle
 * on each of the principle angles and testing for intersections
 */
export class BVHRayVoxeliserPlusThickness extends IVoxeliser {
    protected override _voxelise(mesh: Mesh, voxeliseParams: VoxeliseParams.Input): VoxelMesh {
        const voxelMesh = new VoxelMesh(voxeliseParams);

        const meshDimensions = mesh.getBounds().getDimensions();
        let scale: number;
        let offset = new Vector3(0.0, 0.0, 0.0);
        switch (voxeliseParams.constraintAxis) {
            case 'x':
                scale = (voxeliseParams.size - 1) / meshDimensions.x;
                offset = (voxeliseParams.size % 2 === 0) ? new Vector3(0.5, 0.0, 0.0) : new Vector3(0.0, 0.0, 0.0);
                break;
            case 'y':
                scale = (voxeliseParams.size - 1) / meshDimensions.y;
                offset = (voxeliseParams.size % 2 === 0) ? new Vector3(0.0, 0.5, 0.0) : new Vector3(0.0, 0.0, 0.0);
                break;
            case 'z':
                scale = (voxeliseParams.size - 1) / meshDimensions.z;
                offset = (voxeliseParams.size % 2 === 0) ? new Vector3(0.0, 0.0, 0.5) : new Vector3(0.0, 0.0, 0.0);
                break;
        }

        mesh.setTransform((vertex: Vector3) => {
            return vertex.copy().mulScalar(scale).add(offset);
        });

        // Build BVH
        const triangles = Array<{ x: Number, y: Number, z: Number }[]>(mesh._tris.length);
        for (let triIndex = 0; triIndex < mesh.getTriangleCount(); ++triIndex) {
            const positionData = mesh.getVertices(triIndex);
            triangles[triIndex] = [positionData.v0, positionData.v1, positionData.v2];
        }

        const MAX_TRIANGLES_PER_NODE = 8;
        LOG('Creating BVH...');
        const bvh = new bvhtree.BVH(triangles, MAX_TRIANGLES_PER_NODE);
        LOG('BVH created...');

        // Generate and cast rays inline — no pre-allocation of the ray array.
        const bounds = mesh.getBounds();
        bounds.min.floor();
        bounds.max.ceil();

        const planeDims = Vector3.sub(bounds.max, bounds.min).add(1);
        const numRays = (planeDims.x * planeDims.y) + (planeDims.x * planeDims.z) + (planeDims.y * planeDims.z);
        LOG('Casting rays...');

        const taskHandle = ProgressManager.Get.start('Voxelising');
        let raysProcessed = 0;

        const rayOrigin = new Vector3(0, 0, 0);
        const xDir = axesToDirection(Axes.x);
        const yDir = axesToDirection(Axes.y);
        const zDir = axesToDirection(Axes.z);

        const castRay = (ox: number, oy: number, oz: number, dir: Vector3) => {
            ProgressManager.Get.progress(taskHandle, raysProcessed++ / numRays);
            rayOrigin.x = ox; rayOrigin.y = oy; rayOrigin.z = oz;
            const intersections = bvh.intersectRay(rayOrigin, dir, false);
            for (const intersection of intersections) {
                const point = intersection.intersectionPoint;
                const position = new Vector3(point.x, point.y, point.z);

                const triangle = mesh.getUVTriangle(intersection.triangleIndex);
                const v0 = Vector3.sub(triangle.v1, triangle.v0);
                const v1 = Vector3.sub(triangle.v2, triangle.v0);
                const crossVec = Vector3.cross(v1, v0);
                const depthPosition = position.copy().add(crossVec.normalise().mulScalar(0.5)).round();

                const voxelColour = this._getVoxelColour(
                    mesh,
                    triangle,
                    mesh.getMaterialByTriangle(intersection.triangleIndex),
                    position,
                    voxeliseParams.useMultisampleColouring,
                );

                voxelMesh.addVoxel(position, voxelColour);
                if (!depthPosition.equals(position)) {
                    voxelMesh.addVoxel(depthPosition, voxelColour);
                }
            }
        };

        // x-plane rays
        for (let y = bounds.min.y; y <= bounds.max.y; ++y) {
            for (let z = bounds.min.z; z <= bounds.max.z; ++z) {
                castRay(bounds.min.x - 1, y, z, xDir);
            }
        }
        // y-plane rays
        for (let x = bounds.min.x; x <= bounds.max.x; ++x) {
            for (let z = bounds.min.z; z <= bounds.max.z; ++z) {
                castRay(x, bounds.min.y - 1, z, yDir);
            }
        }
        // z-plane rays
        for (let x = bounds.min.x; x <= bounds.max.x; ++x) {
            for (let y = bounds.min.y; y <= bounds.max.y; ++y) {
                castRay(x, y, bounds.min.z - 1, zDir);
            }
        }

        ProgressManager.Get.end(taskHandle);

        mesh.clearTransform();

        return voxelMesh;
    }
}
