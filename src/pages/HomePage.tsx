import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useNavigationType, useSearchParams } from "react-router-dom";
import { useAuth } from "@/context/AuthContext";
import { ApiError } from "@/services/apiClient";
import type { FeedItem } from "@/types/knowpost";
import AppLayout from "@/components/layout/AppLayout";
import MainHeader from "@/components/layout/MainHeader";
import CourseCard from "@/components/cards/CourseCard";
import LikeFavBar from "@/components/common/LikeFavBar";
import { knowpostService } from "@/services/knowpostService";
import AuthStatus from "@/features/auth/AuthStatus";
import styles from "./HomePage.module.css";

const HomePage = () => {
  const { user, tokens, isLoading } = useAuth();
  const [params, setParams] = useSearchParams();
  const following = params.get("feed") === "following";
  const selectFeed = (id: string) => {
    const next = new URLSearchParams(params);
    if (id === "following") next.set("feed", id);
    else next.delete("feed");
    setParams(next, { replace: true });
  };

  return (
    <AppLayout
      header={
        <MainHeader
          headline="知光 · 让思想有温度，让知识会发光"
          tabs={[
            { id: "discover", label: "发现", active: !following, onSelect: selectFeed },
            { id: "following", label: "关注", active: following, onSelect: selectFeed }
          ]}
          rightSlot={<AuthStatus />}
        />
      }
    >
      {following && isLoading ? (
        <div className={styles.status} role="status">加载中…</div>
      ) : following && (!user || !tokens) ? (
        <LoginPrompt />
      ) : (
        <FeedList key={`${following}:${user?.id ?? "guest"}`} following={following} />
      )}
    </AppLayout>
  );
};

const LoginPrompt = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const login = () => {
    navigate("/login", { state: { from: location.pathname + location.search } });
  };

  return (
    <div className={styles.status}>
      登录后查看你关注的作者发布的知文
      <button type="button" className="ghost-button" onClick={login}>
        去登录
      </button>
    </div>
  );
};

// 只记录最近一次进入详情的位置，返回时重新校验每页的关注关系与可见性。
type ReadingPosition = { key: string; count: number; id: string; top: number };
let lastRead: ReadingPosition | undefined;

const FeedList = ({ following }: { following: boolean }) => {
  const { user, tokens, refresh } = useAuth();
  const location = useLocation();
  const navigation = useNavigationType();
  const key = `${location.key}:${following}:${user?.id ?? "guest"}`;
  const restore = useRef(navigation === "POP" && lastRead?.key === key ? lastRead : undefined);
  const retried = useRef(false);
  const accessToken = tokens?.accessToken;
  const [pages, setPages] = useState<FeedItem[][]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const page = pages.length + 1;

  useEffect(() => {
    if (status !== "loading") return;
    const controller = new AbortController();
    const { signal } = controller;
    if (following && !accessToken) return;
    const request = following && accessToken
      ? knowpostService.followingFeed(page, 20, accessToken, signal)
      : knowpostService.feed(page, 20, signal);
    request.then(result => {
      if (!Array.isArray(result?.items)) throw new Error("无效的知文列表");
      if (signal.aborted) return;
      // 页码分页遇到顶部插入时可能重复返回上一页的知文。
      setPages(previous => {
        const seen = new Set(previous.flat().map(item => item.id));
        return [...previous, result.items.filter(item => !seen.has(item.id))];
      });
      retried.current = false;
      setHasMore(result.hasMore);
      if (!result.hasMore || page >= (restore.current?.count ?? 1)) setStatus("ready");
    }).catch(error => {
      if (signal.aborted) return;
      if (error instanceof ApiError && error.status === 401 && tokens && !retried.current) {
        retried.current = true;
        // 续期成功会更新 tokens，effect 用新令牌重试当前页。失败时会话被清除。
        void refresh(true).then(updated => {
          if (!updated && !signal.aborted) setStatus("error");
        });
        return;
      }
      setStatus("error");
    });
    return () => controller.abort();
  }, [following, accessToken, tokens, refresh, page, status]);

  useLayoutEffect(() => {
    const position = restore.current;
    if (!position || status !== "ready") return;
    restore.current = undefined;
    const card = document.getElementById(`feed-post-${position.id}`);
    if (card) window.scrollBy(0, card.getBoundingClientRect().top - position.top);
    else window.scrollTo(0, 0);
  }, [status]);

  return (
    <>
      {/* 每页单独分栏，追加时已读卡片不会在各列间重新排列。 */}
      {pages.map((items, index) => items.length > 0 && (
        <div className={styles.masonry} key={index}>
          {items.map(item => (
            <div
              key={item.id}
              id={`feed-post-${item.id}`}
              className={styles.masonryItem}
              onClick={event => {
                if (!(event.target instanceof Element) || !event.target.closest("a")) return;
                lastRead = { key, count: pages.length, id: item.id, top: event.currentTarget.getBoundingClientRect().top };
              }}
            >
              <CourseCard
                id={item.id}
                title={item.title}
                summary={item.description ?? ""}
                tags={item.tags ?? []}
                authorTags={(() => {
                  try {
                    return item.tagJson ? (JSON.parse(item.tagJson) as unknown[]).filter((t) => typeof t === "string") as string[] : [];
                  } catch {
                    return [];
                  }
                })()}
                teacher={{ name: item.authorNickname, avatarUrl: item.authorAvatar ?? item.authorAvator }}
                coverImage={item.coverImage}
                to={`/post/${item.id}`}
                footerExtra={
                  <LikeFavBar
                    entityId={item.id}
                    compact
                    initialCounts={{ like: item.likeCount ?? 0, fav: item.favoriteCount ?? 0 }}
                    initialState={{ liked: item.liked, faved: item.faved }}
                  />
                }
              />
            </div>
          ))}
        </div>
      ))}
      <div className={styles.status} role="status">
        {status === "loading" && "加载中…"}
        {status === "error" && "加载失败，请稍后重试"}
        {status === "ready" && !pages[0]?.length && (
          following ? "暂无关注动态，关注作者后就能在这里看到他们的公开知文" : "暂无内容"
        )}
        {(status === "error" || (status === "ready" && hasMore)) && (
          <button type="button" className="ghost-button" onClick={() => {
            retried.current = false;
            setStatus("loading");
          }}>
            {status === "error" ? "重试" : "加载更多"}
          </button>
        )}
      </div>
    </>
  );
};

export default HomePage;
