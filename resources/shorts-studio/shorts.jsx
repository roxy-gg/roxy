import React from 'react'
import {
  AbsoluteFill,
  Audio,
  Composition,
  registerRoot,
  useCurrentFrame,
  useVideoConfig
} from 'remotion'
import { ThreeCanvas } from '@remotion/three'
import { CastCard } from './src/minecraft/cast/CastCard'

const repeat = (n, fn) => Array.from({ length: n }, (_, i) => fn(i))
const tau = Math.PI * 2
const clamp = (x) => Math.min(1, Math.max(0, x))
const mix = (a, b, t) => a + (b - a) * t
function Solid({ at, shape = 'box', size = [1, 1, 1], color, turn = [0, 0, 0], lit = false }) {
  return (
    <mesh position={at} rotation={turn} scale={size}>
      {shape === 'ball' ? (
        <sphereGeometry args={[0.5, 18, 12]} />
      ) : shape === 'cone' ? (
        <coneGeometry args={[0.5, 1, 12]} />
      ) : shape === 'drum' ? (
        <cylinderGeometry args={[0.5, 0.5, 1, 16]} />
      ) : (
        <boxGeometry />
      )}
      {lit ? (
        <meshBasicMaterial color={color} />
      ) : (
        <meshStandardMaterial flatShading color={color} />
      )}
    </mesh>
  )
}

function Stage({ preset, t, accent }) {
  const angle = t * tau
  switch (preset) {
    case 'cut-the-rope':
      return (
        <>
          {[-1, 1].map((x) => (
            <Solid key={x} at={[x * 1.32, 0, 0]} size={[0.14, 10, 0.22]} color="#475565" />
          ))}
          <group
            position={[0, 1.55 - 2.5 * clamp((t - 0.2) * 3) ** 2 + 0.08 * Math.sin(angle * 4), 0]}
          >
            <Solid at={[0, 1.87, 0]} size={[0.06, 2.1, 0.06]} color="#efbe69" />
            {repeat(6, (i) => (
              <Solid
                key={i}
                at={[0, i * 0.28 - 0.7, 0]}
                size={[2, 0.26, 1.3]}
                color={i % 2 ? '#d38a45' : '#ffc979'}
              />
            ))}
            {[-1, 1].map((x) => (
              <group key={x}>
                <Solid at={[x * 0.72, 0, 0.66]} size={[0.12, 1.74, 0.1]} color="#4a2924" />
                <Solid
                  at={[x * (1 + 0.16 * clamp((t - 0.48) * 18)), -0.47, 0]}
                  size={[0.38, 0.32, 1.5]}
                  color={accent}
                />
              </group>
            ))}
          </group>
        </>
      )
    case 'invented-electricity':
      return (
        <>
          <Solid at={[0, -1, 0]} size={[1.1, 1.3, 1.1]} shape="drum" color="#875745" />
          {repeat(5, (i) => (
            <Solid
              key={i}
              at={[0, -0.9 + i * 0.18, 0]}
              shape="drum"
              color="#e39048"
              size={[1.24, 0.1, 1.24]}
            />
          ))}
          <Solid
            shape="ball"
            at={[0, 0.72, 0]}
            size={[1.84, 2.1, 1.84]}
            color={t > 0.32 ? accent : '#568bbc'}
            lit={t > 0.32}
          />
          <pointLight position={[0, 1, 1]} intensity={t > 0.32 ? 12 : 1} color={accent} />
          {repeat(12, (i) => (
            <group key={i} position={[0, 0.72, 0]} rotation={[0, 0, (i * tau) / 12 + angle * 0.08]}>
              <Solid
                at={[0, 1.35, 0]}
                size={[
                  0.08,
                  0.1 + clamp((t - 0.32) * 10) * (0.42 + 0.2 * Math.cos(angle * 3)),
                  0.08
                ]}
                color={accent}
                lit
              />
            </group>
          ))}
        </>
      )
    case 'saved-by-the-stink':
      return (
        <group rotation={[0.1, 0.12, -0.05]}>
          <Solid at={[0, 0, -0.2]} size={[2.65, 3, 0.22]} color="#6f4548" />
          {repeat(5, (i) => {
            const flip = clamp(t * 5 - i)
            return (
              <group
                key={i}
                position={[0, 1.39, 0.14 - i * 0.04]}
                rotation={[-flip * 2.8, 0, flip * 0.2]}
              >
                <Solid at={[0, -1.36, 0]} size={[2.48, 2.72, 0.035]} color="#fff1ce" />
                <Solid at={[0, -0.31, 0.03]} size={[2.48, 0.6, 0.04]} color={accent} />
                {repeat(20, (j) => (
                  <Solid
                    key={j}
                    at={[((j % 5) - 2) * 0.46, -0.92 - Math.floor(j / 5) * 0.49, 0.04]}
                    size={[0.32, 0.31, 0.04]}
                    color={j === i * 4 ? '#e34b41' : '#c2a583'}
                  />
                ))}
              </group>
            )
          })}
        </group>
      )
    case 'invented-lighthouse':
      return (
        <>
          {repeat(6, (i) => (
            <Solid
              key={i}
              shape="drum"
              at={[0, -1.45 + i * 0.47, 0]}
              size={[1.56 - 0.13 * i, 0.48, 1.56 - 0.13 * i]}
              color={i % 2 ? '#fff2cd' : '#d24938'}
            />
          ))}
          <Solid at={[0, 1.17, 0]} shape="drum" size={[1.35, 0.18, 1.35]} color="#1c283c" />
          <Solid at={[0, 1.64, 0]} shape="drum" size={[0.75, 0.8, 0.75]} color={accent} lit />
          <Solid at={[0, 2.26, 0]} shape="cone" size={[1.5, 0.66, 1.5]} color="#ce523e" />
          <group rotation={[0, angle, 0]}>
            <mesh position={[2.1, 1.64, 0]} rotation={[0, 0, Math.PI / 2]}>
              <coneGeometry args={[0.82, 4.2, 16]} />
              <meshBasicMaterial transparent opacity={0.38} depthWrite={false} color={accent} />
            </mesh>
          </group>
          {repeat(16, (i) => (
            <Solid
              key={i}
              at={[0, -1.77 + 0.08 * Math.sin(i + angle * 2), i * 0.47 - 4]}
              size={[15, 0.27, 0.48]}
              color={i % 3 ? '#2669a1' : '#389db6'}
            />
          ))}
        </>
      )
    case 'mc-upgrade-rumah':
      return (
        <group rotation={[0, angle * 0.12, 0]}>
          {repeat(5, (i) => (
            <group key={i} position={[0, -1.36 + i * 0.72 + (1 - clamp(t * 7 - i)) * 7, 0]}>
              <Solid
                at={[0, 0, 0]}
                size={[2.32, 0.7, 1.95]}
                color={i % 2 ? '#b96148' : '#e39756'}
              />
              {[-1, 1].map((x) => (
                <Solid key={x} at={[x * 0.57, 0, 1]} size={[0.42, 0.38, 0.11]} color={accent} lit />
              ))}
              <Solid at={[0, 0.34, 0]} size={[2.54, 0.11, 2.17]} color="#30344a" />
            </group>
          ))}
        </group>
      )
    case 'mc-jatuh-1000-block':
      return (
        <>
          {repeat(22, (i) => (
            <Solid
              key={i}
              at={[i % 2 ? -1.9 : 1.9, ((i * 0.73 + t * 15) % 8) - 4, -1 - (i % 3)]}
              size={[1.4, 0.4, 1.5]}
              color={i % 3 ? '#688788' : '#92c661'}
            />
          ))}
          <group position={[0, 2.15 - 3.1 * t, 0.15]} rotation={[angle, angle / 2, 0.3]}>
            <Solid at={[0, 0, 0]} color={accent} />
            {[-1, 1].map((x) => (
              <Solid key={x} at={[x * 0.2, 0.06, 0.52]} size={[0.1, 0.2, 0.05]} color="#242038" />
            ))}
          </group>
        </>
      )
    case 'mc-babies-are-mined':
      return (
        <>
          {repeat(6, (i) => (
            <group key={i} position={[0, 0, -i * 1.6]}>
              {[-1, 1].map((x) => (
                <Solid key={x} at={[x * 1.6, 0.1, 0]} size={[0.27, 3.8, 0.34]} color="#90604b" />
              ))}
              <Solid at={[0, 2, 0]} size={[3.6, 0.34, 0.38]} color="#c0834e" />
            </group>
          ))}
          <Solid at={[0, -1.25, 0.3]} size={[1.8, 0.8, 1.3]} color="#64617b" />
          <group rotation={[0, angle, 0]} position={[0, 0.1 + Math.cos(angle) * 0.22, 0.3]}>
            <mesh>
              <octahedronGeometry args={[0.76]} />
              <meshStandardMaterial color={accent} emissive={accent} emissiveIntensity={0.35} />
            </mesh>
          </group>
        </>
      )
    case 'mc-menghentikan-petir':
      return (
        <>
          {repeat(7, (i) => (
            <Solid
              key={i}
              at={[0, -1.5 + i * 0.4, 0]}
              size={[2.4 - i * 0.23, 0.39, 2.4 - i * 0.23]}
              color={i % 2 ? '#338487' : '#44b6ac'}
            />
          ))}
          <Solid at={[0, 1.84, 0]} size={[0.14, 1.75, 0.14]} color="#ffa94f" />
          {repeat(8, (i) => (
            <Solid
              key={i}
              at={[(i % 2) * 0.22, 2.69 + i * 0.34, 0]}
              turn={[0, 0, i % 2 ? 0.57 : -0.57]}
              size={[0.09, 0.49, 0.09]}
              color={accent}
              lit
            />
          ))}
          <pointLight
            position={[0, 2, 1]}
            color={accent}
            intensity={Math.max(0, Math.cos(angle * 3)) ** 14 * 60}
          />
        </>
      )
  }
}

function Shot({ scene, t, width, height }) {
  const { preset, accent = '#ffdc73', sky, actor = true, props = [], camera = 'orbit' } = scene
  const voxel = preset.startsWith('mc-')
  const night = preset === 'mc-menghentikan-petir' || preset === 'invented-lighthouse'
  const angle = t * tau
  const horizon = sky ?? (night ? '#242c5a' : voxel ? '#89beda' : '#583948')
  return (
    <ThreeCanvas
      width={width}
      height={height}
      flat
      gl={{ antialias: true }}
      camera={{ position: [0, 0, 10], fov: 46 }}
    >
      <color attach="background" args={[horizon]} />
      <ambientLight intensity={1.55} />
      <directionalLight position={[4, 6, 3]} intensity={2.25} color="#ffe8c7" />
      <directionalLight position={[-3, 1, -2]} intensity={1.6} color="#93bbff" />
      <group
        rotation={[0.13, camera === 'orbit' ? Math.sin((t - 0.5) * 2) * 0.52 : 0.06, 0]}
        scale={camera === 'push' ? 0.9 + t * 0.35 : 1}
        position={[camera === 'pan' ? (t - 0.5) * 1.45 : 0, 0.15, 0]}
      >
        <Solid at={[0, -2.05, 0]} size={[20, 0.6, 18]} color={voxel ? '#46556b' : '#a76147'} />
        {repeat(21, (i) => (
          <Solid
            key={i}
            at={[(i - 10) * 0.88, -1.9, -3.3 - Math.cos(i)]}
            size={[0.87, 2 + Math.sin(i * 21) * 1.3, 0.86]}
            color={i % 2 ? '#486180' : '#34485e'}
          />
        ))}
        {repeat(48, (i) => (
          <Solid
            key={i}
            at={[
              5 * Math.sin(i * 43),
              night ? 5 - ((i * 4.7 + t * 15) % 8) : 1 + (4 * (i % 13)) / 13,
              -2.4
            ]}
            size={[0.025, night ? 0.28 : 0.025, 0.025]}
            color="#e2e7ff"
            lit
          />
        ))}
        <Stage preset={preset} t={t} accent={accent} />
        {actor && (
          <CastCard
            at={[-1.05, -1.74, 1.1]}
            tint="#ffffff"
            outline={4}
            k={0.75}
            draw={{
              seed: 17,
              look: 'right',
              phase: t * 12,
              blink: Math.max(0, Math.cos(angle * 2)) ** 48,
              act: { lean: 0.06 * Math.sin(angle), headTilt: 0.11 * Math.cos(angle) }
            }}
          />
        )}
        {props.map((p, i) => (
          <Solid
            key={i}
            {...p}
            at={p.from.map((v, k) => mix(v, p.to[k], t))}
            turn={[0, (p.spin ?? 0) * angle, 0]}
          />
        ))}
      </group>
    </ThreeCanvas>
  )
}

function Short({ scenes, words = [], audio, green }) {
  const frame = useCurrentFrame()
  const { width, height, fps } = useVideoConfig()
  let start = 0,
    index = 0
  while (index < scenes.length - 1 && start + Math.round(scenes[index].seconds * fps) <= frame)
    start += Math.round(scenes[index++].seconds * fps)
  const scene = scenes[index],
    t = clamp((frame - start) / Math.max(1, Math.round(scene.seconds * fps) - 1))
  const word = words.find((w) => w.start <= frame / fps && frame / fps < w.end)
  const size = Math.min(height * 0.032, width * 0.075)
  const text = {
    position: 'absolute',
    left: '14%',
    width: '72%',
    color: 'white',
    textAlign: 'center',
    fontFamily: 'Arial, sans-serif',
    fontWeight: 900,
    textTransform: 'uppercase',
    fontSize: size,
    lineHeight: 1.05,
    overflowWrap: 'anywhere',
    WebkitTextStroke: `${size * 0.11}px #161426`,
    paintOrder: 'stroke fill',
    textShadow: `0 ${size * 0.08}px #161426`
  }
  return (
    <AbsoluteFill style={{ backgroundColor: green ? '#00ff00' : '#201a34' }}>
      {!green && <Shot key={index} scene={scene} t={t} width={width} height={height} />}
      {!green && scene.title && (
        <div style={{ ...text, top: '12%', opacity: clamp((frame - start + 1) / 5) }}>
          {scene.title}
        </div>
      )}
      {word && (
        <div
          style={{
            ...text,
            top: '71.5%',
            color: green ? '#ffffff' : (scene.accent ?? '#ffe190'),
            transform: `translateY(-50%) scale(${1 + 0.14 * Math.sin(Math.PI * clamp((frame - word.start * fps) / 5))})`
          }}
        >
          {word.text}
        </div>
      )}
      {audio && !green && <Audio src={audio} />}
    </AbsoluteFill>
  )
}
registerRoot(() => (
  <Composition
    id="ShortsStudio"
    component={Short}
    width={1080}
    height={1920}
    fps={30}
    durationInFrames={90}
    calculateMetadata={({ props }) => ({
      width: props.width,
      height: props.height,
      fps: props.fps,
      durationInFrames: props.scenes.reduce(
        (n, s) => n + Math.max(1, Math.round(s.seconds * props.fps)),
        0
      )
    })}
  />
))
