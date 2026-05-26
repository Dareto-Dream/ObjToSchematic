precision mediump float;

uniform mat4 u_worldViewProjection;
uniform float u_voxelSize;
uniform vec3 u_gridOffset;
uniform bool u_ambientOcclusion;
uniform vec3 u_lightDir;
uniform vec3 u_lightColour;
uniform float u_ambientStrength;

attribute vec3 position;
attribute vec3 normal;
attribute vec4 colour;
attribute vec4 occlusion;
attribute vec2 texcoord;

varying float v_lighting;
varying vec4 v_occlusion;
varying vec2 v_texcoord;
varying vec4 v_colour;
varying vec3 v_lightColour;

void main() {
    float diffuse = dot(u_lightDir, abs(normal));
    v_lighting = clamp(diffuse, 0.0, 1.0) * (1.0 - u_ambientStrength) + u_ambientStrength;
    v_lightColour = u_lightColour;
    v_occlusion = occlusion;
    v_texcoord = texcoord;
    v_colour = colour;

    gl_Position = u_worldViewProjection * vec4((position.xyz + u_gridOffset) * u_voxelSize, 1.0);
}
