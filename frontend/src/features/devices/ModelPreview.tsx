import { useEffect, useRef, useState } from 'react'

export function ModelPreview({url}:{url?:string|null}) {
  const canvas=useRef<HTMLCanvasElement>(null)
  const [message,report]=useState('正在加载模型…')
  useEffect(()=>{
    if (!url || !canvas.current) return
    const element=canvas.current
    let alive=true
    let dispose=()=>{}
    async function draw(path:string) {
      const { T, GLTFLoader, disposeScene } = await import('./previewAssets')
      const {scene}=await new GLTFLoader().loadAsync(path)
      if (!alive) { disposeScene(scene); return }
      dispose=()=>disposeScene(scene)
      const renderer=new T.WebGLRenderer({canvas:element,alpha:true,antialias:true})
      dispose=()=>{ disposeScene(scene); renderer.dispose() }
      renderer.setSize(400,240,false)
      const bounds=new T.Box3().setFromObject(scene)
      const radius=bounds.getBoundingSphere(new T.Sphere()).radius
      if (!radius || !Number.isFinite(radius)) throw Error()
      const camera=new T.PerspectiveCamera(38,400/240,radius/100,radius*20)
      const center=bounds.getCenter(new T.Vector3())
      camera.position.set(1,.65,1.5).normalize().multiplyScalar(radius*3.3).add(center)
      camera.lookAt(center)
      const light=new T.DirectionalLight(0xffffff,2.4)
      light.position.set(2,5,3)
      scene.add(new T.HemisphereLight(0xffffff,0xaaaaaa,1.8),light)
      renderer.render(scene,camera)
      report('')
    }
    void draw(url).catch(()=>{if(alive) report('无法预览，请检查模型地址与加载权限。')})
    return ()=>{ alive=false;dispose() }
  },[url])
  if (!url) return null
  return <div className="glass-well col-span-full p-2">
    {message && <p>{message}</p>}
    <canvas aria-label="家具模型预览" className={message?'hidden':'mx-auto h-40 max-w-full'} ref={canvas}/>
  </div>
}
