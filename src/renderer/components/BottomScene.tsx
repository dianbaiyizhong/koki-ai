import '../bottom-scene.css'
import role1 from '../assets/anim/role1.webp'
import role2 from '../assets/anim/role2.webp'
import role3 from '../assets/anim/role3.webp'
import role4 from '../assets/anim/role4.webp'

/**
 * 窗口底部装饰动画(移植自 web 工程的 mhxy 组件):
 * 远山与岩层两层 GPU 合成的横向滚动(transform 动画)+ 四个角色动画 WebP 循环播放。
 * 纯装饰,pointer-events: none,位于背景之上、内容卡片之下。
 */
export default function BottomScene() {
  return (
    <div className="koki-scene" aria-hidden>
      <div className="koki-scene-mountain" />
      <div className="koki-scene-roles">
        <div className="koki-scene-rp1">
          <img src={role1} alt="" draggable={false} />
        </div>
        <div className="koki-scene-rp2">
          <img src={role2} alt="" draggable={false} />
        </div>
        <div className="koki-scene-rp3">
          <img src={role3} alt="" draggable={false} />
        </div>
        <div className="koki-scene-rp4">
          <img src={role4} alt="" draggable={false} />
        </div>
      </div>
      <div className="koki-scene-rock" />
    </div>
  )
}
