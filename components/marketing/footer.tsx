import Image from "next/image";




export function Footer() {
    return(
        <div>


            <div className="mx-auto w-full py-20 text-center font-mono text-xs uppercase leading-relaxed tracking-widest text-ink sm:py-32">

                <p>
                    ***
                </p>

                <p className="mx-auto mt-16 text-center">
                    | PawPaw Labs |
                    <br/>
                    <br/>
                    A little lab making the internet more beautiful
                    <br/>
                    and restoring the magic in technology
                    <br/>
                    <br/>
                    | San Francisco, CA | © 2026 |
                </p>

            </div>


            <div className="flex h-[318px] w-full flex-col p-2 pt-0 lg:h-[496px]">
                <div className="relative flex flex-1 flex-col items-center justify-end overflow-clip rounded-2xl">
                    <Image
                        src="/images/clouds.png"
                        alt=""
                        aria-hidden
                        fill
                        sizes="100vw"
                        className="object-cover"
                    />
                </div>
            </div>
        </div>
    );
}





