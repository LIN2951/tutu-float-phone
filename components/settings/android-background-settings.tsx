"use client";
import { useEffect, useState } from "react";
import { FloatSystem } from "@/lib/float-system";
import { postChatNotification } from "@/lib/chat-system-notification";
import { requestNativeNotifications, refreshNativeNotificationPermission } from "@/lib/android-notifications";
import { loadChatAppSettings, saveChatAppSettings } from "@/lib/chat-storage";
import { DEFAULT_SERVICE_ORIGIN, readAndroidServiceOrigin, saveAndroidServiceOrigin } from "@/lib/android-runtime";

export function AndroidBackgroundSettings({ onNotice }: { onNotice: (text: string) => void }) {
    const [notify, setNotify] = useState(false);
    const [keepAlive, setKeepAlive] = useState(false);
    const [origin, setOrigin] = useState(readAndroidServiceOrigin);

    useEffect(() => {
        void refreshNativeNotificationPermission().then(granted => setNotify(granted && loadChatAppSettings().browserNotificationsEnabled === true)).catch(() => undefined);
        void FloatSystem.getKeepAlive().then(result => setKeepAlive(result.enabled)).catch(() => undefined);
    }, []);

    const toggleNotify = async () => {
        const next = !notify;
        if (next && !await requestNativeNotifications()) { onNotice("系统没有授予通知权限，请到手机设置里开启"); return; }
        saveChatAppSettings({ ...loadChatAppSettings(), browserNotificationsEnabled: next });
        setNotify(next);
    };
    const toggleKeepAlive = async () => {
        const next = !keepAlive;
        try {
            if (next) await requestNativeNotifications();
            await FloatSystem.setKeepAlive({ enabled: next });
            setKeepAlive(next);
        } catch (error) { onNotice(error instanceof Error ? error.message : String(error)); }
    };
    const testNotify = async () => {
        if (!await requestNativeNotifications()) { onNotice("系统没有授予通知权限，请到手机设置里开启"); return; }
        ["这是第一条测试消息", "第二条，应该一条条弹出来", "第三条，点“标为已读”可以一起清掉"].forEach((body, index) =>
            window.setTimeout(() => postChatNotification({ sessionId: "float-test", title: "测试角色", body }, true), index * 1200));
    };
    const openSystemSettings = () => void FloatSystem.openNotificationSettings().catch(() => onNotice("请安装最新的 APK 后再试"));
    const openBattery = () => void FloatSystem.openBatterySettings().catch(() => onNotice("请安装最新的 APK 后再试"));
    const saveOrigin = () => {
        try { saveAndroidServiceOrigin(origin); setOrigin(readAndroidServiceOrigin()); onNotice("网站地址已保存"); }
        catch (error) { onNotice(error instanceof Error ? error.message : "网址格式不正确"); }
    };

    return <section className="app-card update-actions">
        <button type="button" role="switch" aria-checked={notify} onClick={() => void toggleNotify()}><span>消息通知：{notify ? "已开启" : "已关闭"}<small>应用在后台时，角色发来消息会弹出系统通知</small></span></button>
        <button type="button" onClick={() => void testNotify()}><span>发送测试通知<small>连发三条，检查弹出效果</small></span></button>
        <button type="button" onClick={openSystemSettings}><span>系统通知设置<small>小米等机型需在这里打开“悬浮通知”和“锁屏通知”，才会弹出来</small></span></button>
        <button type="button" onClick={openBattery}><span>后台不被中断<small>在打开的页面里把省电策略设为“无限制”，音乐和消息在后台更稳定</small></span></button>
        <button type="button" role="switch" aria-checked={keepAlive} onClick={() => void toggleKeepAlive()}><span>后台保活：{keepAlive ? "已开启" : "已关闭"}<small>让角色在后台也能按时发消息；更耗电，通知栏会常驻一条提示</small></span></button>
        <div style={{ padding: "12px 16px", display: "flex", flexDirection: "column", gap: 8 }}>
            <label htmlFor="float-origin">网站服务地址</label>
            <input id="float-origin" className="ui-input" value={origin} placeholder={DEFAULT_SERVICE_ORIGIN} onChange={event => setOrigin(event.target.value)} />
            <button type="button" className="ui-btn" onClick={saveOrigin}>保存地址</button>
        </div>
    </section>;
}
