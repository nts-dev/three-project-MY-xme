/* eslint-disable */
import { RigidBody } from "@react-three/rapier";
import * as React from "react";
import useGame from "../../hooks/useGame";
import {useLoader} from "@react-three/fiber";
import {useEffect, useRef, useState} from "react";
import {TextureLoader} from "three";
import {Q} from "@nozbe/watermelondb";
import database from "../../database";
import { useModelPlacement } from "./ProjectModelPlacement";
import { placeModelPoint } from "./modelPlacement";

// Project 126 on the terrain map: the walking floor of the selected building level only inside the
// building (the TradeStar shell), [centre x, centre z, width x, depth z] in the model's coordinates
// (placed with the model on the map: modelPlacement.js);
// outside, the terrain is the ground.
const BUILDING_FOOTPRINTS = {
    126: [[13.7, 10.5, 38.2, 21]],
};

/** footprintOnly: only the building's floor (a terrain scene's ground is the terrain itself). */
export default function Floor({ footprintOnly = false }) {
    const projectId = useGame((state) => state.projectID);
    const dfTexture = useLoader(TextureLoader, `${import.meta.env.VITE_VIDEO_URL}/BedFrame_albedo.jpg`);
    const floorHeight = useGame((state)  => state.floorHeight)
    const setFloorHeight = useGame((state)  => state.setFloorHeight)
    const characterRef = useGame((state)  => state.characterRef)
    const center= useGame((state) => state.searchCenter);

    const placement = useModelPlacement(projectId);
    const [material, setMaterial] = useState();
    const rigidBodyRef = useRef(null);
    const roomsCollection = database.collections.get('rooms');


    useEffect(() => {

       setMaterial(
           <meshStandardMaterial
               map={dfTexture}
               colorWrite={false}
               depthTest={false}
               depthWrite={false}
               transparent={false}
               opacity={0}
               color={'grey'}
           />
       );

    }, [projectId, dfTexture]);


    useEffect(() => {

        if (rigidBodyRef.current) {
            const currentPosition = rigidBodyRef.current.translation();
            rigidBodyRef.current.setTranslation({ x: currentPosition.x, y: String(projectId).includes("153_L1") ? floorHeight + 0.4 : floorHeight , z: currentPosition.z }, true);
        }
        if (characterRef) {
            const currentPosition = characterRef.translation();
            characterRef.setTranslation({ x: currentPosition.x, y: String(projectId).includes("153_L1") ? floorHeight + 0.4 : floorHeight, z: currentPosition.z }, true);
        }
    }, [floorHeight]);

    const findFloors = async () => {
        const rooms = await roomsCollection.query(Q.where('room_id', parseInt(projectId.toString()))).fetch()
        // @ts-ignore
        const floors = rooms[0]?._raw?.floors

        if(!floors){
            return;
        }

        const floorList = JSON.parse(floors)

        for(let i=0; i < floors.length-1;i++){
            const floor = floorList[i]/100
            const nFloor = floorList[i+1]/100
            if(center.y>=floor && center.y<nFloor){
                setFloorHeight(floor)
                return
            }
        }
        setFloorHeight(floorList[floorList.length-1]/100)


    }

    useEffect(() => {
        if(center){
            findFloors()
        }

    }, [center,projectId]);
    return (
        <RigidBody ref={rigidBodyRef}  type="fixed" key={`${projectId}${footprintOnly ? "-building" : ""}`} >
            {footprintOnly ? (BUILDING_FOOTPRINTS[projectId] || []).map(([x, z, w, d]) => {
                const [px, pz] = placeModelPoint(placement, x, z);
                return (
                    <mesh
                        key={`${x},${z}`}
                        position={[px, -0.36, pz]}
                        rotation={[0, placement ? (placement.yawDeg * Math.PI) / 180 : 0, 0]}
                    >
                        <boxGeometry args={[w * (placement?.scale[0] ?? 1), 0.5, d * (placement?.scale[1] ?? 1)]} />
                        {material}
                    </mesh>
                );
            }) : projectId==125?(<mesh  position={[-35, -0.36, 12]} rotation={[0,57.2958*159.0129,0]}>
                    <boxGeometry args={[333,0.5,160]} />
                    {material}
                </mesh>):
                (<mesh   position={projectId==120?[0, 0.03, 0]:[18, -0.36, -35]} rotation={[0,57.2958*270.0108,0]}>
                    <boxGeometry args={projectId==120?[3850,0.5,2400]:[38500,0.5,24000]} />
                    {material}
                </mesh>)
            }
        </RigidBody>
    );
}
